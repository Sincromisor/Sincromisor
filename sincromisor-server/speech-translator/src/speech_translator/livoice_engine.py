"""公式 LIVoice の CUDA 推論を排他ワーカーの同期セッション契約に接続する。"""

import gc
import importlib
import logging
from collections.abc import Callable, Generator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from time import perf_counter
from traceback import clear_frames
from typing import Literal, Protocol

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel, ValidationError
from sincro_models import SpeechTranslatorInitializeRequest

from .engine import (
    EngineOutput,
    ModelValidationError,
    TranslationEngine,
    TranslationSession,
)
from .models.process_argument import QuantizationMode

type FloatSamples = NDArray[np.float32]
type QuantizationScope = Literal["thinker", "all"]

LOGGER = logging.getLogger("sincro.SpeechTranslator")

# 公式リアルタイム推論と同じ WRITE 判定の確率しきい値を全対応方向に適用する。
WRITE_THRESHOLDS = {"ja2en": 0.2, "en2ja": 0.2, "ja2ja": 0.2, "en2en": 0.2}

# 起動設定で受け付ける weight-only 量子化方式と INT4 カーネルの形状整合単位。
QUANTIZATION_MODES: tuple[QuantizationMode, ...] = (
    "bf16",
    "thinker-int8",
    "thinker-int4",
    "int4",
)
# PyTorch 標準の _weight_int4pack_mm (TILE_PACKED_TO_4D) が要求する入出力の倍数制約。
INT4_GROUP_SIZE = 128
INT4_OUT_FEATURES_ALIGN = 16


def validate_quantization(quantization: str) -> QuantizationMode:
    """量子化指定を検証し、未対応値では暗黙フォールバックせず失敗させる。"""
    if quantization == "bf16":
        return "bf16"
    if quantization == "thinker-int8":
        return "thinker-int8"
    if quantization == "thinker-int4":
        return "thinker-int4"
    if quantization == "int4":
        return "int4"
    raise ValueError(f"Unsupported quantization mode: {quantization}")


def _build_quantization_spec(
    quantization: QuantizationMode,
) -> tuple[QuantizationScope, object, int] | None:
    """量子化方式から対象範囲・torchao 設定・入力次元の整合単位を返す。

    `bf16` では `torchao` を読み込まない。量子化指定時に `torchao` が欠如していれば、
    暗黙に `bf16` へ戻さず `RuntimeError` で起動を失敗させる。
    """
    if quantization == "bf16":
        return None
    try:
        quant_mod = importlib.import_module("torchao.quantization")
    except ModuleNotFoundError as exc:
        raise RuntimeError(
            f"LIVoice quantization '{quantization}' requires torchao"
        ) from exc
    if quantization == "thinker-int8":
        return ("thinker", quant_mod.Int8WeightOnlyConfig(), 1)
    # 既定の PLAIN 形式は追加の mslk 依存を要求するため、PyTorch 標準カーネルで動く
    # TILE_PACKED_TO_4D と高速変換の TINYGEMM を明示指定する。
    packing_mod = importlib.import_module(
        "torchao.quantization.quantize_.workflows.int4.int4_packing_format"
    )
    algo_mod = importlib.import_module(
        "torchao.quantization.quantize_.workflows.int4.int4_choose_qparams_algorithm"
    )
    config = quant_mod.Int4WeightOnlyConfig(
        group_size=INT4_GROUP_SIZE,
        int4_packing_format=packing_mod.Int4PackingFormat.TILE_PACKED_TO_4D,
        int4_choose_qparams_algorithm=algo_mod.Int4ChooseQParamsAlgorithm.TINYGEMM,
    )
    scope: QuantizationScope = "thinker" if quantization == "thinker-int4" else "all"
    return (scope, config, INT4_GROUP_SIZE)


def _quantization_targets(
    model: object, scope: QuantizationScope
) -> list[tuple[str, object]]:
    """層単位で GPU 転送・量子化する `(名前, モジュール)` 列を返す。

    `scope="thinker"` は `thinker_model.model.layers` のみ、`scope="all"` はさらに
    `audio_encoder`・`audio_proj`・`talker` 配下の線形層群を対象に含める。
    `thinker_model.lm_head` は `embed_tokens` と重み共有（`tie_word_embeddings=true`）
    されているため、独立量子化による共有解除と VRAM 増加を防ぐ目的で両スコープから除外する。
    """
    thinker_model = getattr(model, "thinker_model", None)
    thinker_body = getattr(thinker_model, "model", None)
    thinker_layers = getattr(thinker_body, "layers", None)
    if thinker_layers is None or len(thinker_layers) == 0:
        raise RuntimeError("LIVoice model is missing thinker_model.model.layers")
    targets: list[tuple[str, object]] = [
        (f"thinker_model.model.layers.{index}", layer)
        for index, layer in enumerate(thinker_layers)
    ]
    if scope == "thinker":
        return targets

    audio_encoder = getattr(model, "audio_encoder", None)
    encoder_body = getattr(audio_encoder, "encoder", None)
    encoder_layers = getattr(encoder_body, "layers", None)
    adapter = getattr(audio_encoder, "adapter", None)
    audio_proj = getattr(model, "audio_proj", None)
    talker = getattr(model, "talker", None)
    talker_decoder = getattr(talker, "decoder", None)
    talker_layers = getattr(talker_decoder, "layers", None)
    if (
        encoder_layers is None
        or len(encoder_layers) == 0
        or adapter is None
        or audio_proj is None
        or talker_layers is None
        or len(talker_layers) == 0
    ):
        raise RuntimeError(
            "LIVoice model is missing required audio_encoder/audio_proj/talker modules"
        )
    targets.extend(
        (f"audio_encoder.encoder.layers.{index}", layer)
        for index, layer in enumerate(encoder_layers)
    )
    targets.append(("audio_encoder.adapter", adapter))
    targets.append(("audio_proj", audio_proj))
    targets.extend(
        (f"talker.decoder.layers.{index}", layer)
        for index, layer in enumerate(talker_layers)
    )
    for attr in ("thinker_proj", "fusion", "text_proj", "llm_decoder"):
        submod = getattr(talker, attr, None)
        if submod is None:
            raise RuntimeError(f"LIVoice model is missing talker.{attr}")
        targets.append((f"talker.{attr}", submod))
    return targets


# INT4 (TILE_PACKED_TO_4D) の出力次元 16 倍数制約を満たさない既知の除外層（6565x1024）。
_INT4_ALLOWED_UNALIGNED_TARGETS = frozenset({"talker.llm_decoder"})


def _is_aligned_linear(module: object, linear_type: type, group_align: int) -> bool:
    """量子化対象の線形層かつ INT4 カーネルの形状制約を満たすかを判定する。"""
    if not isinstance(module, linear_type):
        return False
    if group_align <= 1:
        return True
    in_features = getattr(module, "in_features", 0)
    out_features = getattr(module, "out_features", 0)
    return (
        isinstance(in_features, int)
        and isinstance(out_features, int)
        and in_features % group_align == 0
        and out_features % INT4_OUT_FEATURES_ALIGN == 0
    )


class _DeviceMovable(Protocol):
    def to(self, device: str) -> object: ...


def _move_and_quantize_model(
    model: _DeviceMovable,
    device: str,
    quantization: QuantizationMode,
    *,
    linear_type: type,
    sync_and_clear: Callable[[], None],
    spec: tuple[QuantizationScope, object, int] | None = None,
    quantize_fn: Callable[..., object] | None = None,
) -> int:
    """モデルを GPU へ配置し、指定時は層単位で weight-only 量子化を適用する。

    12 GB 級 GPU で BF16 全展開による起動時 OOM を防ぐため、量子化時は対象層を
    1 モジュールずつ GPU へ移してから量子化し、最後に残りの非量子化層を転送する。
    """
    resolved_spec = spec if spec is not None else _build_quantization_spec(quantization)
    if resolved_spec is None:
        model.to(device)
        sync_and_clear()
        return 0

    scope, config, group_align = resolved_spec
    raw_quantize = (
        quantize_fn
        if quantize_fn is not None
        else getattr(importlib.import_module("torchao.quantization"), "quantize_", None)
    )
    if raw_quantize is None:
        raise RuntimeError("torchao.quantization.quantize_ is unavailable")
    if not callable(raw_quantize):
        raise TypeError("torchao.quantization.quantize_ must be callable")
    apply_quant: Callable[..., object] = raw_quantize
    quantized_count = 0

    for target_name, target in _quantization_targets(model, scope):
        move = getattr(target, "to", None)
        if callable(move):
            move(device)
        if isinstance(target, linear_type):
            if _is_aligned_linear(target, linear_type, group_align):
                apply_quant(
                    target,
                    config,
                    filter_fn=lambda mod, _fqn: isinstance(mod, linear_type),
                )
                quantized_count += 1
            elif target_name not in _INT4_ALLOWED_UNALIGNED_TARGETS:
                raise RuntimeError(
                    f"Unexpected unaligned linear target for '{quantization}': {target_name}"
                )
            continue

        def make_filter(prefix: str) -> Callable[[object, str], bool]:
            def filter_fn(module: object, fqn: str) -> bool:
                nonlocal quantized_count
                if not isinstance(module, linear_type):
                    return False
                if not _is_aligned_linear(module, linear_type, group_align):
                    full_name = f"{prefix}.{fqn}" if fqn else prefix
                    if full_name not in _INT4_ALLOWED_UNALIGNED_TARGETS:
                        raise RuntimeError(
                            f"Unexpected unaligned linear layer for '{quantization}': {full_name}"
                        )
                    return False
                quantized_count += 1
                return True

            return filter_fn

        apply_quant(target, config, filter_fn=make_filter(target_name))

    if quantized_count == 0:
        raise RuntimeError(
            f"LIVoice quantization '{quantization}' matched zero linear layers"
        )
    model.to(device)
    sync_and_clear()
    return quantized_count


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


def select_loudest_prompt_window(
    samples: FloatSamples,
    sample_rate: int = 16000,
    window_sec: float = 2.0,
    step_ms: int = 20,
) -> FloatSamples:
    """20ms 刻みで二乗和が最大の最大2秒区間を選ぶ。同点なら先頭側を使う。"""
    window = round(sample_rate * window_sec)
    step = round(sample_rate * step_ms / 1000)
    if samples.size <= window:
        return samples
    # 累積和で20ms刻みの完全な窓のエネルギーを比較する。
    starts = np.arange(0, samples.size - window + 1, step)
    energy = np.concatenate(([0.0], np.cumsum(samples.astype(np.float64) ** 2)))
    start = int(starts[np.argmax(energy[starts + window] - energy[starts])])
    return samples[start : start + window]


@dataclass(eq=False)
class _VoiceReference:
    """公式 SlidingSpeechDecoder が参照する固定特徴と見本内のサンプル位置。"""

    start_sample: int
    end_sample: int
    embedding: object
    tokens: NDArray[np.int64]
    mel: object

    @property
    def token_count(self) -> int:
        """プロンプトの音声トークン数を返す。"""
        return len(self.tokens)


class FixedReference:
    """見本全体の話者特徴と最大音量区間のプロンプトを一度だけ抽出する。

    LiveSession の入力時計は更新するが、無音リセットを含め特徴は同じものを返し続ける。
    """

    def __init__(
        self,
        samples: FloatSamples,
        speaker: Callable[[FloatSamples], object],
        prompter: Callable[[FloatSamples], tuple[NDArray[np.int64], object]],
    ) -> None:
        clip = select_loudest_prompt_window(samples)
        embedding = speaker(samples)
        tokens, mel = prompter(clip)
        if embedding is None or not tokens.size:
            raise ValueError("Invalid voice reference")
        self.current = _VoiceReference(0, samples.size, embedding, tokens, mel)
        self.consumed = 0
        self.updates = 1
        self.audio = np.empty(0, dtype=np.float32)

    def advance(self, samples: FloatSamples) -> None:
        """消費した入力サンプル数だけを加算する。"""
        self.consumed += samples.size

    def for_write(self) -> _VoiceReference:
        """各 WRITE に同じ特徴を返す。"""
        return self.current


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


def _decode_pcm(pcm: bytes) -> FloatSamples:
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / np.float32(32768)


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
        self._feed(_decode_pcm(pcm))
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


def _clear_cuda_graph_caches(model: object) -> list[str]:
    """LIVoice モデルが属性へキャッシュした CUDA Graph と静的 KV 領域を破棄する。

    重みを CPU へ移すと既録 CUDA Graph の参照する GPU アドレスが無効化され、
    復帰後に古いアドレスを再生して無音・空出力になるため、退避前に必ず破棄する。
    """
    removed: list[str] = []
    model_dict = getattr(model, "__dict__", None)
    if isinstance(model_dict, dict):
        for key in [k for k in list(model_dict) if k.startswith("_thinker_static")]:
            model_dict.pop(key, None)
            removed.append(f"model.{key}")
    talker = getattr(model, "talker", None)
    talker_dict = getattr(talker, "__dict__", None)
    if isinstance(talker_dict, dict):
        for key in ("_decode_graphs", "_trial_second_graph"):
            if key in talker_dict:
                talker_dict.pop(key, None)
                removed.append(f"talker.{key}")
    return removed


def _move_speech_decoder(model: object, device: str) -> None:
    """`object.__setattr__` で外付けされた CosyVoice 声码器（flow / HiFT）を移動する。"""
    decoder = getattr(model, "speech_decoder", None)
    if decoder is None:
        return
    for part in decoder:
        move = getattr(part, "to", None)
        if callable(move):
            move(device)


class LIVoiceEngine(TranslationEngine):
    """重みと Silero VAD を共有し、排他ワーカーごとに推論状態を生成する。"""

    def __init__(
        self,
        model_dir: str | Path | None,
        quantization: QuantizationMode = "bf16",
    ) -> None:
        self._quantization = validate_quantization(quantization)
        # "cuda" / "cpu" に加え途中失敗時の "partial" を区別し、退避・復帰の双方から回復可能にする。
        self._device_state: Literal["cuda", "cpu", "partial"] = "cuda"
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
        """CUDA 同期後に GC とキャッシュ回収を実行する。"""
        self._torch.cuda.synchronize(self._device)
        gc.collect()
        self._torch.cuda.empty_cache()

    def offload_to_cpu(self) -> bool:
        """待機中に CUDA Graph・静的 KV・本体重み・声码器を CPU へ退避し VRAM を解放する。

        転送開始前に "partial" へ遷移し、全転送完了時のみ "cpu" へ確定することで、
        途中失敗しても後続の offload_to_cpu()（残存VRAM回収）と ensure_ready()（GPU修復）の
        双方が正常に再実行できるようにする。
        """
        if self._device_state == "cpu":
            return False
        started = perf_counter()
        self._device_state = "partial"
        try:
            _clear_cuda_graph_caches(self._model)
            self._model.to("cpu")
            _move_speech_decoder(self._model, "cpu")
            self._device_state = "cpu"
        except BaseException as error:
            clear_frames(error.__traceback__)
            LOGGER.warning(
                {
                    "event": "translator_model_offload",
                    "action": "offload_to_cpu",
                    "quantization": self._quantization,
                    "duration_ms": (perf_counter() - started) * 1000,
                    "outcome": "failed",
                },
                exc_info=True,
            )
            raise
        finally:
            try:
                self._sync_and_clear_cuda()
            except Exception:
                LOGGER.warning(
                    "Failed to clear CUDA cache after translator CPU offload.",
                    exc_info=True,
                )
        LOGGER.info(
            {
                "event": "translator_model_offload",
                "action": "offload_to_cpu",
                "quantization": self._quantization,
                "duration_ms": (perf_counter() - started) * 1000,
                "outcome": "success",
            }
        )
        return True

    def ensure_ready(self) -> bool:
        """CPU 退避中または途中失敗状態の本体重みと声码器を CUDA へ自動復帰する。

        復帰途中で失敗した場合は、例外フレームの参照を解放したうえで残存 GPU テンソルを
        可能な限り CPU へ戻し、全回収できたら "cpu"、一部失敗したら "partial" を維持する。
        """
        if self._device_state == "cuda":
            return False
        started = perf_counter()
        self._device_state = "partial"
        try:
            _clear_cuda_graph_caches(self._model)
            self._model.to(self._device)
            _move_speech_decoder(self._model, self._device)
            self._torch.cuda.synchronize(self._device)
            self._device_state = "cuda"
        except BaseException as error:
            clear_frames(error.__traceback__)
            rolled_back = self._rollback_to_cpu_best_effort()
            self._device_state = "cpu" if rolled_back else "partial"
            LOGGER.warning(
                {
                    "event": "translator_model_offload",
                    "action": "restore_to_cuda",
                    "quantization": self._quantization,
                    "duration_ms": (perf_counter() - started) * 1000,
                    "outcome": "failed",
                },
                exc_info=True,
            )
            raise
        LOGGER.info(
            {
                "event": "translator_model_offload",
                "action": "restore_to_cuda",
                "quantization": self._quantization,
                "duration_ms": (perf_counter() - started) * 1000,
                "outcome": "success",
            }
        )
        return True

    def _rollback_to_cpu_best_effort(self) -> bool:
        """CUDA 復帰失敗時に本体と声码器を個別に CPU へ戻し CUDA キャッシュを回収する。"""
        all_ok = True
        _clear_cuda_graph_caches(self._model)
        try:
            self._model.to("cpu")
        except Exception:
            all_ok = False
            LOGGER.warning(
                "Failed to roll back LIVoice model to CPU after CUDA restore failure.",
                exc_info=True,
            )
        decoder = getattr(self._model, "speech_decoder", None)
        if decoder is not None:
            for index, part in enumerate(decoder):
                try:
                    move = getattr(part, "to", None)
                    if callable(move):
                        move("cpu")
                except Exception:
                    all_ok = False
                    LOGGER.warning(
                        "Failed to roll back speech_decoder[%d] to CPU after CUDA restore failure.",
                        index,
                        exc_info=True,
                    )
        try:
            self._sync_and_clear_cuda()
        except Exception:
            LOGGER.warning(
                "Failed to clear CUDA cache after translator restore rollback.",
                exc_info=True,
            )
        return all_ok

    def _initialize(self, directory: Path) -> None:
        self._torch = importlib.import_module("torch")
        torch = self._torch
        if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
            raise RuntimeError("LIVoice requires CUDA with bfloat16 support")
        self._device = str(torch.device("cuda", torch.cuda.current_device()))
        torch.cuda.set_device(self._device)
        if not importlib.import_module("model.qwen3_5_compat").fla_kernels_available():
            raise RuntimeError("LIVoice requires fla-core CUDA kernels")
        vad = importlib.import_module("inference.realtime_vad")
        self._gate_class = vad.SilenceResetGate
        self._detector = importlib.import_module("inference.silero_vad").SileroFrameVad(
            threshold=vad.ONSET_THRESHOLD
        )
        self._session_class = importlib.import_module(
            "inference.live_session"
        ).LiveSession
        infer_common = importlib.import_module("inference.infer_common")
        base_model = importlib.import_module("model.base_model")
        voxtral_compat = importlib.import_module("model.voxtral_compat")
        infer_s2st = importlib.import_module("inference.infer_s2st")
        speech_decoder = importlib.import_module("model.speech_decoder")

        def sync_and_clear() -> None:
            torch.cuda.synchronize(self._device)
            gc.collect()
            torch.cuda.empty_cache()

        try:
            model, tokenizer, ids = infer_common.load_model(
                str(directory), dtype="bfloat16"
            )
            quantized_layers = _move_and_quantize_model(
                model,
                self._device,
                self._quantization,
                linear_type=torch.nn.Linear,
                sync_and_clear=sync_and_clear,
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
            sync_and_clear()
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
        if request.voice_sample is not None:
            with self._torch.inference_mode():
                reference = FixedReference(
                    _decode_pcm(request.voice_sample), self._speaker, self._prompter
                )
        gate = self._gate_class(self._detector)
        try:
            session = self._make_session(request.direction, audio)
        except BaseException as error:
            # 復帰直後の CUDA Graph 再構築等で OOM した場合は中途半端なキャッシュを残さず回収する。
            clear_frames(error.__traceback__)
            if restored:
                rolled_back = self._rollback_to_cpu_best_effort()
                self._device_state = "cpu" if rolled_back else "partial"
            else:
                _clear_cuda_graph_caches(self._model)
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
