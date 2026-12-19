"""逐帧 Silero VAD，供实时推理（`inference.realtime_server`）使用。

负责两件事：会话开头等待语音起始；开口之后按语音概率累计静音时长，连续静音达到
`realtime_vad.SILENCE_RESET_SEC` 时重置翻译上下文。除此之外，音频（包括短暂停顿）都照常
转发——句子内的停顿由模型自己的 WAIT / WRITE 决策处理，不靠外部切段。
"""
import numpy as np

FRAME = 512          # 16kHz 下 32ms，Silero VAD 的帧长
SR = 16000


class SileroFrameVad:
    """逐帧 Silero VAD（有内部状态，按流式顺序调用）。pip 包自带权重，不联网。"""

    def __init__(self, threshold=0.5):
        import torch
        from silero_vad import load_silero_vad
        self._torch = torch
        self.model = load_silero_vad()
        self.threshold = threshold
        self.model.reset_states()

    def reset(self):
        self.model.reset_states()

    def score(self, frame):
        """返回这一帧的语音概率（0–1）。"""
        with self._torch.no_grad():
            p = self.model(self._torch.from_numpy(np.ascontiguousarray(frame, dtype=np.float32)), SR)
        return float(p)

    def is_speech(self, frame):
        return self.score(frame) >= self.threshold
