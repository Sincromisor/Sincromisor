"""発話の開始条件と、VADが発話と判定したPCMの集計。"""

from dataclasses import dataclass
from math import sqrt

import numpy as np

# Sileroの継続閾値。開始閾値をこれ以上に制限してヒステリシスを維持する。
VAD_CONTINUE_THRESHOLD = 0.35


@dataclass(frozen=True)
class VadOnsetConfig:
    """開始に必要な確率と連続時間。32msフレームの境界で採用する。"""

    start_threshold: float = 0.5
    # 32msの単発・2連続の検出を除外する初期値。短い発話に合わせて調整できる。
    min_speech_ms: int = 96

    def __post_init__(self) -> None:
        """設定の誤りを接続開始前に検出する。32msで従来同様の開始判定となる。"""
        if not VAD_CONTINUE_THRESHOLD <= self.start_threshold <= 1.0:
            raise ValueError("VAD start threshold must be between 0.35 and 1.0")
        if not 32 <= self.min_speech_ms <= 500:
            raise ValueError(
                "VAD minimum speech duration must be between 32 and 500 ms"
            )


DEFAULT_VAD_ONSET = VadOnsetConfig()


@dataclass
class VadSpeechMetrics:
    """候補または成立済み発話の有音判定フレームを集計する。無音と先行音声は含めない。"""

    samples: int = 0
    max_probability: float = 0.0
    sum_squares: float = 0.0
    peak: float = 0.0

    def add(self, pcm: np.ndarray, probability: float) -> None:
        """PCMの絶対値と二乗を浮動小数点で計算し、int16のオーバーフローを避ける。"""
        values = pcm.astype(np.float64)
        self.samples += pcm.size
        self.max_probability = max(self.max_probability, probability)
        self.sum_squares += float(np.dot(values, values))
        self.peak = max(self.peak, float(np.max(np.abs(values))))

    def log_fields(self) -> dict[str, int | float]:
        """PCMの振幅はint16の値域で、RMSはサンプル数で重み付けして返す。"""
        return {
            "vad_speech_samples": self.samples,
            "vad_max_probability": self.max_probability,
            "vad_pcm_rms": sqrt(self.sum_squares / self.samples)
            if self.samples
            else 0.0,
            "vad_pcm_peak": self.peak,
        }
