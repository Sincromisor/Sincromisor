"""PCM位置を基準に発話を組み立てる。推論と通信はWorkerが担当する。"""

import time
from collections import deque

import numpy as np
from sincro_models import SpeechExtractorResult

from .vad_onset import (
    DEFAULT_VAD_ONSET,
    VAD_CONTINUE_THRESHOLD,
    VadOnsetConfig,
    VadSpeechMetrics,
)


class TurnState:
    """接続内で一つだけ持つ。差分送信バッファと推論用履歴を別々に保持する。"""

    SAMPLE_RATE = 16000
    PRE_ROLL = 8000
    HISTORY = 128000
    PARTIAL = 3200
    # 未完了のまま待ち続けない上限。品質評価前の初期値であり最適値ではない。
    MAX_SILENCE = 48000

    def __init__(
        self,
        session_id: str,
        max_silence_ms: int,
        *,
        start_speech_id: int = 0,
        sequence_offset: int = 0,
        vad_onset: VadOnsetConfig = DEFAULT_VAD_ONSET,
    ) -> None:
        """RTCから通知された採番起点で新規発話を開始する。音声状態は接続ごとに初期化する。"""
        if not 1 <= max_silence_ms <= 3000:
            raise ValueError("max_silence_ms must be between 1 and 3000")
        self.candidate_samples = max_silence_ms * 16
        self.vad_onset = vad_onset
        self.min_speech_samples = vad_onset.min_speech_ms * (self.SAMPLE_RATE // 1000)
        self.onset_at = -1.0
        self.vad_metrics = VadSpeechMetrics()
        self.result = SpeechExtractorResult(
            session_id=session_id,
            start_at=-1,
            speech_id=start_speech_id,
            sequence_id=sequence_offset,
        )
        self.position = 0
        self.last_speech = 0
        self.silence = 0
        self.active = False
        self.vad_active = False
        self.attempted: tuple[int, int] | None = None
        self.history: deque[np.ndarray] = deque()
        self.history_size = 0
        self.unsent: list[np.ndarray] = []
        self.unsent_size = 0

    @property
    def token(self) -> tuple[int, int]:
        """発話IDと最後のSpeech末尾位置。再開発話で旧判定を無効にする。"""
        return self.result.speech_id, self.last_speech

    def feed(self, pcm: np.ndarray, probability: float) -> SpeechExtractorResult | None:
        """32msの連続PCMを保持し、発話中だけ約200msごとに差分を返す。"""
        self.position += pcm.size
        self.history.append(pcm)
        self.history_size += pcm.size
        if not self.active:
            if not self._accept_onset(pcm, probability):
                return None
        else:
            self._continue_turn(pcm, probability)
        self._trim_history(self.HISTORY)
        # 無音は次の発話再開か終端で送る。確定パケットを非空に保つ。
        if self.vad_active and self.unsent_size >= self.PARTIAL:
            return self._emit(False)
        return None

    def _accept_onset(self, pcm: np.ndarray, probability: float) -> bool:
        """開始確率が連続した時間を測り、先行音声と候補のPCMをまとめて採用する。"""
        if probability < self.vad_onset.start_threshold:
            if self.vad_metrics.samples:
                self.onset_at = -1.0
                self.vad_metrics = VadSpeechMetrics()
            self._trim_history(self.PRE_ROLL)
            return False
        if self.vad_metrics.samples == 0:
            self.onset_at = time.time()
        self.vad_metrics.add(pcm, probability)
        if self.vad_metrics.samples < self.min_speech_samples:
            # 待機時の先行500msを維持し、開始候補をその後ろに積む。
            return False
        self.active = self.vad_active = True
        self.last_speech = self.position
        self.result.start_at = self.onset_at
        self.unsent = list(self.history)
        self.unsent_size = self.history_size
        return True

    def _continue_turn(self, pcm: np.ndarray, probability: float) -> None:
        """成立済み発話には継続閾値を使い、休止後の再開は即時検出する。"""
        self.vad_active = probability >= (
            VAD_CONTINUE_THRESHOLD
            if self.vad_active
            else self.vad_onset.start_threshold
        )
        if self.vad_active:
            self.last_speech = self.position
            self.silence = 0
            self.vad_metrics.add(pcm, probability)
        else:
            self.silence += pcm.size
        self.unsent.append(pcm)
        self.unsent_size += pcm.size

    def candidate(self) -> tuple[tuple[int, int], np.ndarray] | None:
        """同じ休止では一度だけ推論する。履歴は別スレッドへ渡せる所有コピーにする。"""
        if (
            not self.active
            or self.silence < self.candidate_samples
            or self.attempted == self.token
        ):
            return None
        self.attempted = self.token
        return self.token, np.concatenate(tuple(self.history))

    def accepts(self, token: tuple[int, int]) -> bool:
        """発話再開・確定後の遅着を拒否する。"""
        return (
            self.active
            and self.silence >= self.candidate_samples
            and token == self.token
        )

    def finish(self) -> SpeechExtractorResult:
        """保持した無音まで一度だけ送る。次発話へ音声もモデル判定も持ち越さない。"""
        if not self.active or not self.unsent_size:
            raise RuntimeError("Cannot finish inactive or empty turn")
        result = self._emit(True)
        self.result.speech_id += 1
        self.result.start_at = -1
        self.active = False
        self.vad_active = False
        self.onset_at = -1.0
        self.vad_metrics = VadSpeechMetrics()
        self.silence = 0
        self.attempted = None
        self.history.clear()
        self.history_size = 0
        return result

    def _emit(self, confirmed: bool) -> SpeechExtractorResult:
        """送信済みPCMを再送しない。結果オブジェクトも送信キューへ所有権を渡す。"""
        # Python整数は拡張できるが、通信上は符号付き64ビットでそろえる。
        if not (
            0 <= self.result.speech_id < 2**63
            and 0 <= self.result.sequence_id < 2**63 - 1
        ):
            raise ValueError("Extractor identity exhausted or invalid")
        self.result.sequence_id += 1
        result = self.result.model_copy(
            update={"voice": np.concatenate(self.unsent), "confirmed": confirmed}
        )
        self.unsent = []
        self.unsent_size = 0
        return result

    def _trim_history(self, limit: int) -> None:
        """切り捨ては先頭だけに限定し、時間軸上の間を詰めない。"""
        while self.history_size > limit:
            first = self.history.popleft()
            excess = self.history_size - limit
            removed = min(excess, first.size)
            self.history_size -= removed
            if removed < first.size:
                self.history.appendleft(first[removed:])
