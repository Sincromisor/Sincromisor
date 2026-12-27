"""公式 LIVoice の CUDA 推論を排他ワーカーの同期セッション契約に接続する。

モデルの検証・ロード・セッション生成を担い、量子化は `livoice_quantization`、
話者見本抽出は `livoice_voice_reference`、CPU 退避・GPU 復帰は `livoice_offload` へ委譲する。
"""

import importlib
import logging
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from pathlib import Path
from traceback import clear_frames
from typing import Literal, Protocol

import numpy as np
from pydantic import BaseModel, ValidationError
from sincro_models import SpeechTranslatorInitializeRequest

from .engine import (
    EngineOutput,
    ModelValidationError,
    TranslationEngine,
    TranslationSession,
)
from .livoice_offload import (
    DeviceState,
    clear_cuda_graph_caches,
    offload_model_to_cpu,
    restore_model_to_cuda,
    rollback_to_cpu_best_effort,
    sync_and_clear_cuda,
)
from .livoice_quantization import (
    INT4_GROUP_SIZE,
    QUANTIZATION_MODES,
    QuantizeOptions,
    move_and_quantize_model,
    validate_quantization,
)
from .livoice_voice_reference import (
    FixedReference,
    FloatSamples,
    decode_pcm_s16le,
    select_loudest_prompt_window,
)
from .models.process_argument import QuantizationMode

LOGGER = logging.getLogger("sincro.SpeechTranslator")

# 公式リアルタイム推論と同じ WRITE 判定の確率しきい値を全対応方向に適用する。
WRITE_THRESHOLDS = {"ja2en": 0.2, "en2ja": 0.2, "ja2ja": 0.2, "en2en": 0.2}

__all__ = [
    "INT4_GROUP_SIZE",
    "QUANTIZATION_MODES",
    "WRITE_THRESHOLDS",
    "FixedReference",
    "LIVoiceEngine",
    "LIVoiceSession",
    "ModelValidationError",
    "select_loudest_prompt_window",
    "validate_model_dir",
    "validate_quantization",
]


class _ModelConfig(BaseModel):
    talker_cond_positions: Literal["answer"] | None = None


def validate_model_dir(model_dir: str | Path | None) -> Path:
    """固定モデルの設定と声色特徴抽出に必要なファイルを検証する。"""
    if model_dir is None:
        raise ModelValidationError("model_not_found")
    directory = Path(model_dir).expanduser().resolve()
    config = directory / "config.json"
    if not config.is_file():
        raise ModelValidationError("model_not_found")
    try:
        _ModelConfig.model_validate_json(config.read_bytes())
    except (OSError, ValidationError) as exc:
        raise ModelValidationError("invalid_config") from exc
    decoder = directory / "speech_decoder"
    if not all(
        (decoder / name).is_file()
        for name in ("campplus.onnx", "speech_tokenizer_v3.onnx")
    ):
        raise ModelValidationError("invalid_model")
    return directory


@contextmanager
def _preserve_root_logger() -> Generator[None]:
    """CosyVoice の import 時の basicConfig から共通ログ設定を保護する。"""
    root = logging.getLogger()
    level, handlers = root.level, root.handlers.copy()
    try:
        yield
    finally:
        root.setLevel(level)
        root.handlers[:] = handlers


class _LiveRuntime(Protocol):
    @property
    def text(self) -> str: ...

    def push(self, wav: FloatSamples) -> object: ...
    def reset_after_silence(self) -> None: ...
    def finish(self) -> object: ...
    def close(self) -> None: ...
    def warmup(self) -> None: ...


class _Gate(Protocol):
    def push(
        self, samples: FloatSamples, *, final: bool = False
    ) -> Iterator[FloatSamples | None]: ...


class LIVoiceSession(TranslationSession):
    """VAD の入力順序を保って推論し、各呼び出しで新規24kHz PCMのみを回収する。"""

    def __init__(self, session: _LiveRuntime, gate: _Gate, audio: list[bytes]) -> None:
        self._session = session
        self._gate = gate
        self._audio = audio
        self._heard = False

    def _feed(self, samples: FloatSamples, *, final: bool = False) -> None:
        for chunk in self._gate.push(samples, final=final):
            if chunk is None:
                if self._heard:
                    self._session.reset_after_silence()
            else:
                self._heard = True
                self._session.push(chunk)

    def _output(self) -> EngineOutput:
        output = EngineOutput(self._session.text, b"".join(self._audio))
        self._audio.clear()
        return output

    def step(self, pcm: bytes) -> EngineOutput:
        """16kHz s16le 入力を処理して確定全文と新規音声を返す。"""
        self._feed(decode_pcm_s16le(pcm))
        return self._output()

    def finish(self) -> EngineOutput:
        """VAD の端数とモデルの残りを確定する。無発声時は推論を行わない。"""
        self._feed(np.empty(0, dtype=np.float32), final=True)
        if self._heard:
            self._session.finish()
        return self._output()

    def close(self) -> None:
        """セッションの CUDA キャッシュと出力バッファを解放する。"""
        self._session.close()
        self._audio.clear()


class LIVoiceEngine(TranslationEngine):
    """重みと Silero VAD を共有し、排他ワーカーごとに推論状態を生成する。"""

    def __init__(
        self,
        model_dir: str | Path | None,
        quantization: QuantizationMode = "bf16",
    ) -> None:
        self._quantization = validate_quantization(quantization)
        # "cuda" / "cpu" に加え途中失敗時の "partial" を区別し、退避・復帰の双方から回復可能にする。
        self._device_state: DeviceState = "cuda"
        directory = validate_model_dir(model_dir)
        # CUDA 依存は選択時だけ読み込む。声コードの遅延 import も保護範囲に含める。
        with _preserve_root_logger():
            self._initialize(directory)
            with self._torch.random.fork_rng(devices=[self._device]):
                warmup = self._make_session("ja2en", [])
                try:
                    warmup.warmup()
                    self._torch.cuda.synchronize(self._device)
                finally:
                    warmup.close()

    @property
    def is_offloaded_to_cpu(self) -> bool:
        """モデル重みと声码器が完全に CPU へ退避済みかどうかを返す。"""
        return self._device_state == "cpu"

    def _sync_and_clear_cuda(self) -> None:
        sync_and_clear_cuda(self._torch, self._device)

    def offload_to_cpu(self) -> bool:
        """待機中に CUDA Graph・静的 KV・本体重み・声码器を CPU へ退避し VRAM を解放する。

        転送開始前に "partial" へ遷移し、全転送完了時のみ "cpu" へ確定することで、
        途中失敗しても後続の offload_to_cpu() と ensure_ready() の双方が再実行できる。
        """
        if self._device_state == "cpu":
            return False
        self._device_state = "partial"
        offload_model_to_cpu(self._model, self._torch, self._device, self._quantization)
        self._device_state = "cpu"
        return True

    def ensure_ready(self) -> bool:
        """CPU 退避中または途中失敗状態の本体重みと声码器を CUDA へ自動復帰する。"""
        if self._device_state == "cuda":
            return False
        self._device_state = "partial"

        def set_rollback_state(state: DeviceState) -> None:
            self._device_state = state

        restore_model_to_cuda(
            self._model,
            self._torch,
            self._device,
            self._quantization,
            on_rollback_state=set_rollback_state,
        )
        self._device_state = "cuda"
        return True

    def _verify_cuda_environment(self) -> None:
        self._torch = importlib.import_module("torch")
        if (
            not self._torch.cuda.is_available()
            or not self._torch.cuda.is_bf16_supported()
        ):
            raise RuntimeError("LIVoice requires CUDA with bfloat16 support")
        self._device = str(
            self._torch.device("cuda", self._torch.cuda.current_device())
        )
        self._torch.cuda.set_device(self._device)
        if not importlib.import_module("model.qwen3_5_compat").fla_kernels_available():
            raise RuntimeError("LIVoice requires fla-core CUDA kernels")

    def _load_vad_and_session_types(self) -> None:
        vad = importlib.import_module("inference.realtime_vad")
        self._gate_class = vad.SilenceResetGate
        self._detector = importlib.import_module("inference.silero_vad").SileroFrameVad(
            threshold=vad.ONSET_THRESHOLD
        )
        self._session_class = importlib.import_module(
            "inference.live_session"
        ).LiveSession

    def _initialize(self, directory: Path) -> None:
        self._verify_cuda_environment()
        self._load_vad_and_session_types()
        infer_common = importlib.import_module("inference.infer_common")
        base_model = importlib.import_module("model.base_model")
        voxtral_compat = importlib.import_module("model.voxtral_compat")
        infer_s2st = importlib.import_module("inference.infer_s2st")
        speech_decoder = importlib.import_module("model.speech_decoder")
        try:
            model, tokenizer, ids = infer_common.load_model(
                str(directory), dtype="bfloat16"
            )
            quantized_layers = move_and_quantize_model(
                model,
                self._device,
                self._quantization,
                QuantizeOptions(
                    linear_type=self._torch.nn.Linear,
                    sync_and_clear=self._sync_and_clear_cuda,
                ),
            )
            processor = base_model.VoxtralAudioProcessor(
                voxtral_compat.VoxtralFeatureExtractor.from_pretrained(str(directory))
            )
            dec_dir, yaml_path = speech_decoder.resolve_speech_decoder(
                str(directory), str(directory / "speech_decoder"), None
            )
            model.config.talker_config_yaml = yaml_path
            model.attach_speech_decoder(
                dec_dir, device=self._device, cosyvoice_repo=None, strict=True
            )
            speaker = infer_s2st.CampplusSpeaker(str(Path(dec_dir) / "campplus.onnx"))
            prompter = infer_s2st.build_source_prompt(
                True,
                dec_dir,
                str(directory / "speech_decoder" / "speech_tokenizer_v3.onnx"),
            )
            self._sync_and_clear_cuda()
        except SystemExit as exc:
            raise RuntimeError("LIVoice model initialization failed") from exc
        self._model = model
        self._tokenizer = tokenizer
        self._ids = ids
        self._speaker = speaker
        self._prompter = prompter
        self._model.audio_processor = processor
        LOGGER.info(
            "LIVoice model ready",
            extra={
                "event": "translator_model_ready",
                "quantization": self._quantization,
                "quantized_linear_layers": quantized_layers,
            },
        )

    def _make_session(self, direction: str, audio: list[bytes]) -> _LiveRuntime:
        def on_pcm(samples: FloatSamples) -> None:
            audio.append((np.clip(samples, -1.0, 1.0) * 32767).astype("<i2").tobytes())

        with self._torch.inference_mode():
            return self._session_class(
                self._model,
                self._tokenizer,
                self._ids,
                direction[3:],
                device=self._device,
                speaker=self._speaker,
                prompter=self._prompter,
                chunk_ms=1920,
                write_threshold=WRITE_THRESHOLDS[direction],
                on_pcm=on_pcm,
                pin_talker_sos=True,
                flush_write_tail=True,
                dual=True,
                dual_thinker=True,
                keep_source=False,
                on_source=lambda _samples: None,
                anchor_sec=0.0,
            )

    def open(self, request: SpeechTranslatorInitializeRequest) -> TranslationSession:
        """退避中なら GPU へ復帰したうえで方向と声色を初期化する。"""
        restored = self.ensure_ready()
        audio: list[bytes] = []
        reference = None
        try:
            if request.voice_sample is not None:
                with self._torch.inference_mode():
                    reference = FixedReference(
                        decode_pcm_s16le(request.voice_sample),
                        self._speaker,
                        self._prompter,
                    )
            gate = self._gate_class(self._detector)
            session = self._make_session(request.direction, audio)
        except BaseException as error:
            # 復帰直後の CUDA Graph 再構築等で OOM した場合は中途半端なキャッシュを残さず回収する。
            clear_frames(error.__traceback__)
            if restored:
                rolled_back = rollback_to_cpu_best_effort(
                    self._model, self._torch, self._device
                )
                self._device_state = "cpu" if rolled_back else "partial"
            else:
                clear_cuda_graph_caches(self._model)
                try:
                    self._sync_and_clear_cuda()
                except Exception:
                    LOGGER.warning(
                        "Failed to clear CUDA cache after session open failure.",
                        exc_info=True,
                    )
            raise
        if reference is not None:
            # 公式 LiveSession.reference は RollingSourceReference を保持する属性だが、
            # 固定見本モードでは同じ duck-typing 契約を満たす FixedReference へ差し替える。
            setattr(session, "reference", reference)  # noqa: B010  # reason: 外部コードの属性型と FixedReference の差し替えを型検査と両立させる。
        return LIVoiceSession(session, gate, audio)
