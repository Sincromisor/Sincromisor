"""LIVoice 向けの PCM 変換と話者見本プロンプト抽出。"""

from collections.abc import Callable
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

type FloatSamples = NDArray[np.float32]


def decode_pcm_s16le(pcm: bytes) -> FloatSamples:
    """16-bit little-endian 符号付き PCM を [-1.0, 1.0) の float32 配列へ変換する。"""
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / np.float32(32768)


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
