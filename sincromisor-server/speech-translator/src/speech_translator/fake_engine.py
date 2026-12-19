"""GPUなしで翻訳契約を確認する決定的な疑似推論エンジン。"""

import math
import struct

from sincro_models import SpeechTranslatorInitializeRequest

from .engine import EngineOutput, TranslationEngine, TranslationSession

# 疑似音声（24 kHzモノラルs16le）でOpus符号化と口形同期が反応する基本周波数と振幅。
_FAKE_SAMPLE_RATE = 24_000
_FAKE_AMPLITUDE = 4_000.0


class FakeSession(TranslationSession):
    """入力区間ごとに固定語を追加し、入力長に応じたテスト音声を生成する。"""

    def __init__(self, request: SpeechTranslatorInitializeRequest) -> None:
        self._word = " translated" if request.direction.endswith("en") else " 翻訳"
        # 固定声色指定時は音高を変えて結合検証で声色差を観測しやすくする。
        self._base_hz = 260.0 if request.voice_sample is not None else 200.0
        self._phase_sample = 0
        self._text = ""
        self._pending = bytearray()

    def step(self, pcm: bytes) -> EngineOutput:
        """0.1秒単位で出力し、端数はfinishまで蓄積する。"""
        self._pending.extend(pcm)
        if len(self._pending) < 3200:
            return EngineOutput(self._text)
        return self._emit()

    def _emit(self) -> EngineOutput:
        samples = len(self._pending) // 2
        self._pending.clear()
        self._text += self._word
        out_samples = samples * 3 // 2
        # 16kHzから24kHzへ長さを換算し、連続位相の決定的な正弦波合成PCMを返す。
        buf = bytearray(out_samples * 2)
        for idx in range(out_samples):
            t = (self._phase_sample + idx) / _FAKE_SAMPLE_RATE
            val = int(
                _FAKE_AMPLITUDE
                * (
                    0.65 * math.sin(2.0 * math.pi * self._base_hz * t)
                    + 0.35 * math.sin(2.0 * math.pi * self._base_hz * 2.0 * t)
                )
            )
            struct.pack_into("<h", buf, idx * 2, val)
        self._phase_sample += out_samples
        return EngineOutput(self._text, bytes(buf))

    def finish(self) -> EngineOutput:
        """最後の0.1秒未満の入力も出力する。"""
        return self._emit() if self._pending else EngineOutput(self._text)

    def close(self) -> None:
        """残余入力を破棄する。"""
        self._pending.clear()


class FakeEngine(TranslationEngine):
    """接続ごとに独立した疑似セッションを作る。"""

    def open(self, request: SpeechTranslatorInitializeRequest) -> TranslationSession:
        """方向に応じた疑似セッションを返す。"""
        return FakeSession(request)
