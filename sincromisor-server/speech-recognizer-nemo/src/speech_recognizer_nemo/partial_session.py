"""接続単位で暫定認識の実行方針（throttled / cpu / gpu）を調停し、確定時は必ずGPUで認識する。"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from threading import Lock
from time import perf_counter
from traceback import clear_frames
from typing import Protocol

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.recognizer_worker import RecognitionSession

from .models.SpeechRecognizerNemoProcessArgument import RecognizerPartialMode

DEFAULT_PARTIAL_MIN_INTERVAL_MS = 600
PARTIAL_SAMPLE_RATE = 16000
# 長発話で累積PCM全体のGPU再推論が過密にならないよう、累積音声長に応じて実効間隔を段階拡張する。
# 5秒未満の短い会話発話はmin_interval_msを維持し、長発話だけGPU負荷と活性VRAMを抑える。
PARTIAL_DYNAMIC_THROTTLE_TIERS: tuple[tuple[float, float], ...] = (
    (15.0, 2.5),
    (5.0, 1.5),
)


class _GpuRecognizer(Protocol):
    """確定認識およびGPU暫定認識を実行する共有ワーカーの最小契約。"""

    def recognize(
        self, request: SpeechExtractorResult, /
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]: ...


@dataclass(frozen=True)
class PartialRecognitionConfig:
    """接続ごとの暫定処理モード、CPU暫定セッション生成関数、先読みフックを束ねる。

    `on_cpu_partial_start` は `mode == "cpu"` で初回暫定認識を返却する直前に
    CPU暫定実行器上で接続ロックを解放してから呼ばれるため、非ブロッキングな予約処理だけを渡す。
    """

    mode: RecognizerPartialMode = "throttled"
    min_interval_ms: int = DEFAULT_PARTIAL_MIN_INTERVAL_MS
    create_cpu_session: Callable[[], RecognitionSession] | None = None
    on_cpu_partial_start: Callable[[], None] | None = None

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
        # 接続固有の逐次状態はCPU暫定・GPU実行器と切断処理から参照される。
        # 推論中も保持し、使用中のKodamaセッションを別スレッドで解放させない。
        self._lock = Lock()
        self._worker = worker
        self._config = config
        self._clock = clock
        self._last_gpu_partial_at: float | None = None
        self._last_partial_result: list[tuple[str, float | None]] | None = None
        self._active_speech_id: int | None = None
        self._cpu_session: RecognitionSession | None = None
        self._prewarm_triggered_for_speech = False
        self._prewarm_hook_failed = False
        self._closed = False

    def uses_cpu_partial_executor(self, request: SpeechExtractorResult) -> bool:
        """不変のモード設定に従ってCPU暫定専用実行器へ振り分ける。"""
        return self._config.mode == "cpu" and not request.confirmed

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """接続内の認識・発話切替を排他し、GPU先読み予約はロック外で行う。"""
        try:
            with self._lock:
                result = self._recognize_locked(request)
                cpu_session = self._reserve_prewarm(request)
            if cpu_session is not None:
                self._trigger_prewarm(cpu_session)
            return result
        finally:
            del request

    def _recognize_locked(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """接続ロックの保持中に発話状態を更新し、対応するモデルで認識する。"""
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
            self._reset_utterance_state()
        self._active_speech_id = request.speech_id
        if self._config.mode == "gpu":
            return self._worker.recognize(request)
        if self._config.mode == "throttled":
            return self._recognize_throttled_partial(request)
        return self._recognize_cpu_partial(request)

    def close(self) -> None:
        """実行中の接続内推論を待ってから状態を解放し、以後の認識を拒否する。"""
        with self._lock:
            self._closed = True
            self._reset_utterance_state()

    def _effective_partial_interval_seconds(
        self, request: SpeechExtractorResult
    ) -> float:
        """累積音声長（16 kHz PCM）に応じてthrottledモードの実効暫定間隔を返す。"""
        base_sec = self._config.min_interval_ms / 1000.0
        audio_seconds = int(request.voice.size) / PARTIAL_SAMPLE_RATE
        for threshold_seconds, multiplier in PARTIAL_DYNAMIC_THROTTLE_TIERS:
            if audio_seconds >= threshold_seconds:
                return base_sec * multiplier
        return base_sec

    def _recognize_throttled_partial(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """実効間隔内の暫定要求はGPUを呼ばず直前本文（初回は空文）で応答を返す。"""
        now = self._clock()
        min_interval_sec = self._effective_partial_interval_seconds(request)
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

    def _reserve_prewarm(
        self, request: SpeechExtractorResult
    ) -> RecognitionSession | None:
        """CPU暫定完了後、発話ごとの先読み予約を接続ロック内で確定する。"""
        if not self.uses_cpu_partial_executor(request) or self._cpu_session is None:
            return None
        # GPU実行器が公開する退避状態だけを参照する。発話中の再退避にも対応する。
        needs_prewarm = not self._prewarm_triggered_for_speech or bool(
            getattr(self._worker, "is_offloaded_to_cpu", False)
        )
        if (
            not needs_prewarm
            or self._prewarm_hook_failed
            or self._config.on_cpu_partial_start is None
        ):
            return None
        self._prewarm_triggered_for_speech = True
        return self._cpu_session

    def _trigger_prewarm(self, cpu_session: RecognitionSession) -> None:
        """GPU先読みの予約を接続ロック外で通知し、失敗は同じ発話にだけ記録する。"""
        hook = self._config.on_cpu_partial_start
        if hook is None:
            return
        try:
            hook()
        except Exception:
            with self._lock:
                # 通知中に確定・切断されても、次の発話の状態を汚さない。
                if self._cpu_session is cpu_session:
                    self._prewarm_hook_failed = True
            logging.getLogger(__name__).warning(
                "CPU partial prewarm hook failed.", exc_info=True
            )

    def _reset_utterance_state(self) -> None:
        """接続ロックの保持中にCPUセッションと暫定キャッシュを解放する。"""
        if self._cpu_session is not None:
            try:
                self._cpu_session.close()
            finally:
                self._cpu_session = None
        self._last_gpu_partial_at = None
        self._last_partial_result = None
        self._active_speech_id = None
        self._prewarm_triggered_for_speech = False
        self._prewarm_hook_failed = False
