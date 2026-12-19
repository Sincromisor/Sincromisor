"""接続単位で暫定認識の実行方針（throttled / cpu / gpu）を調停し、確定時は必ずGPUで認識する。"""

from collections.abc import Callable
from dataclasses import dataclass
from time import perf_counter
from traceback import clear_frames
from typing import Protocol

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.recognizer_worker import RecognitionSession

from .models.SpeechRecognizerNemoProcessArgument import RecognizerPartialMode

DEFAULT_PARTIAL_MIN_INTERVAL_MS = 600


class _GpuRecognizer(Protocol):
    """確定認識およびGPU暫定認識を実行する共有ワーカーの最小契約。"""

    def recognize(
        self, request: SpeechExtractorResult, /
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]: ...


@dataclass(frozen=True)
class PartialRecognitionConfig:
    """接続ごとの暫定処理モードと、必要時のみ使うCPU暫定セッション生成関数を束ねる。"""

    mode: RecognizerPartialMode = "throttled"
    min_interval_ms: int = DEFAULT_PARTIAL_MIN_INTERVAL_MS
    create_cpu_session: Callable[[], RecognitionSession] | None = None

    def __post_init__(self) -> None:
        if self.min_interval_ms <= 0:
            raise ValueError("partial min_interval_ms must be positive")
        if self.mode == "cpu" and self.create_cpu_session is None:
            raise ValueError(
                "create_cpu_session is required when partial_mode is 'cpu'"
            )


class PartialRecognitionSession:
    """単一WebSocket接続の暫定認識状態を所有する。

    接続間で前回暫定本文・最終GPU推論時刻・Kodama CPU状態を共有せず、
    確定要求の処理前および接続終了時に確実に解放・初期化する。
    """

    def __init__(
        self,
        worker: _GpuRecognizer,
        config: PartialRecognitionConfig,
        *,
        clock: Callable[[], float] = perf_counter,
    ) -> None:
        self._worker = worker
        self._config = config
        self._clock = clock
        self._last_gpu_partial_at: float | None = None
        self._last_partial_result: list[tuple[str, float | None]] | None = None
        self._active_speech_id: int | None = None
        self._cpu_session: RecognitionSession | None = None
        self._closed = False

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """暫定要求は設定モードで処理し、確定要求はCPU状態を解放後に即時GPU認識する。"""
        try:
            if self._closed:
                raise RuntimeError("Recognition session is closed")
            if request.confirmed:
                # 確定時は補助CPU状態や暫定キャッシュを先に解放し、全累積PCMをGPUで確定する。
                self._reset_utterance_state()
                return self._worker.recognize(request)
            if (
                self._active_speech_id is not None
                and self._active_speech_id != request.speech_id
            ):
                # 発話IDが切り替わった場合は前回発話の暫定状態を持ち越さない。
                self._reset_utterance_state()
            self._active_speech_id = request.speech_id
            if self._config.mode == "gpu":
                return self._worker.recognize(request)
            if self._config.mode == "throttled":
                return self._recognize_throttled_partial(request)
            return self._recognize_cpu_partial(request)
        finally:
            del request

    def close(self) -> None:
        """切断時に未確定のCPU状態・暫定キャッシュを解放し、以後の推論を受け付けない。"""
        self._reset_utterance_state()
        self._closed = True

    def _recognize_throttled_partial(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """最小間隔内の暫定要求はGPUを呼ばず直前本文（初回は空文）で応答を返す。"""
        now = self._clock()
        min_interval_sec = self._config.min_interval_ms / 1000.0
        if (
            self._last_gpu_partial_at is not None
            and (now - self._last_gpu_partial_at) < min_interval_sec
        ):
            cached = (
                list(self._last_partial_result)
                if self._last_partial_result is not None
                else [("", None)]
            )
            return (
                SpeechRecognizerResult(
                    session_id=request.session_id,
                    speech_id=request.speech_id,
                    sequence_id=request.sequence_id,
                    start_at=request.start_at,
                    confirmed=False,
                    result=cached,
                ),
                None,
            )
        try:
            result, trace = self._worker.recognize(request)
        except BaseException as error:
            clear_frames(error.__traceback__)
            self._reset_utterance_state()
            raise
        self._last_gpu_partial_at = self._clock()
        self._last_partial_result = (
            list(result.result) if result.result else [("", None)]
        )
        return result, trace

    def _recognize_cpu_partial(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """未確定要求だけを接続固有のKodama CPUセッションへ委譲する。"""
        try:
            if self._cpu_session is None:
                create_session = self._config.create_cpu_session
                if create_session is None:
                    raise RuntimeError("CPU partial recognizer is not configured")
                self._cpu_session = create_session()
            result, _trace = self._cpu_session.recognize(request)
            return result, None
        except BaseException as error:
            clear_frames(error.__traceback__)
            self._reset_utterance_state()
            raise
        finally:
            del request

    def _reset_utterance_state(self) -> None:
        """発話区切り・終了・異常時にCPUセッションと暫定キャッシュを確実に解放する。"""
        if self._cpu_session is not None:
            try:
                self._cpu_session.close()
            finally:
                self._cpu_session = None
        self._last_gpu_partial_at = None
        self._last_partial_result = None
        self._active_speech_id = None
