"""公式 LIVoice の CUDA 推論を排他ワーカーの同期セッション契約に接続する。"""

import importlib
import logging
from collections.abc import Callable, Generator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace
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

type FloatSamples = NDArray[np.float32]

# 公式リアルタイム推論と同じ WRITE 判定の確率しきい値を全対応方向に適用する。
WRITE_THRESHOLDS = {"ja2en": 0.2, "en2ja": 0.2, "ja2ja": 0.2, "en2en": 0.2}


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


class LIVoiceEngine(TranslationEngine):
    """重みと Silero VAD を共有し、排他ワーカーごとに推論状態を生成する。"""

    def __init__(self, model_dir: str | Path | None) -> None:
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
        args = SimpleNamespace(
            model_dir=str(directory),
            device=self._device,
            dtype="bfloat16",
            cosyvoice_dir=str(directory / "speech_decoder"),
            cosyvoice_repo=None,
            no_vocoder=False,
            no_speaker=False,
            source_prompt=True,
            prompt_tokenizer=str(
                directory / "speech_decoder" / "speech_tokenizer_v3.onnx"
            ),
        )
        try:
            (
                self._model,
                self._tokenizer,
                self._ids,
                processor,
                self._speaker,
                _,
                _,
                self._prompter,
            ) = importlib.import_module("inference.infer_common").setup_runtime(
                args, require_speaker=True
            )
        except SystemExit as exc:
            raise RuntimeError("LIVoice model initialization failed") from exc
        self._model.audio_processor = processor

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
        """方向と声色を初期化し、固定見本の抽出失敗は開始前に通知する。"""
        audio: list[bytes] = []
        reference = None
        if request.voice_sample is not None:
            with self._torch.inference_mode():
                reference = FixedReference(
                    _decode_pcm(request.voice_sample), self._speaker, self._prompter
                )
        gate = self._gate_class(self._detector)
        session = self._make_session(request.direction, audio)
        if reference is not None:
            # 公式 LiveSession.reference は RollingSourceReference を保持する属性だが、
            # 固定見本モードでは同じ duck-typing 契約を満たす FixedReference へ差し替える。
            setattr(session, "reference", reference)  # noqa: B010  # reason: 外部コードの属性型と FixedReference の差し替えを型検査と両立させる。
        return LIVoiceSession(session, gate, audio)
