"""Extract aligned 25 Hz speech tokens and 50 Hz log-mel features for CosyVoice Flow."""
import os
from typing import Optional, Tuple

import numpy as np
import torch

SR16, SR24 = 16000, 24000
TOKEN_MEL_RATIO = 2
TOKENIZER_NAME = 'speech_tokenizer_v3.onnx'
# Match the Fun-CosyVoice3 feat_extractor settings.
MEL_FFT, MEL_HOP, MEL_BANDS = 1920, 480, 80


def find_tokenizer(decoder_dir: Optional[str] = None, explicit: Optional[str] = None) -> Optional[str]:
    """`--prompt_tokenizer` > `<speech_decoder>/speech_tokenizer_v3.onnx` > 环境变量 COSYVOICE_SPEECH_TOKENIZER。"""
    for p in (explicit, os.path.join(decoder_dir, TOKENIZER_NAME) if decoder_dir else None,
              os.environ.get('COSYVOICE_SPEECH_TOKENIZER')):
        if p and os.path.isfile(p):
            return p
    return None


class SourcePrompt:
    def __init__(self, tokenizer_onnx: str, threads: int = 4):
        import librosa
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.log_severity_level = 3
        so.intra_op_num_threads = threads
        self.sess = ort.InferenceSession(tokenizer_onnx, sess_options=so, providers=['CPUExecutionProvider'])
        self.inputs = [i.name for i in self.sess.get_inputs()]
        self.whisper_filters = torch.from_numpy(
            librosa.filters.mel(sr=SR16, n_fft=400, n_mels=128)).float()          # (128, 201)
        self.prompt_filters = torch.from_numpy(
            librosa.filters.mel(sr=SR24, n_fft=MEL_FFT, n_mels=MEL_BANDS))
        self.prompt_window = torch.hann_window(MEL_FFT, dtype=torch.float32)

    # ---------------------------------------------------------------- token
    def _whisper_log_mel(self, wav16: np.ndarray) -> torch.Tensor:
        """whisper.log_mel_spectrogram(audio, n_mels=128) 的等价实现 -> (1, 128, T)。"""
        audio = torch.from_numpy(np.ascontiguousarray(wav16, dtype=np.float32))
        stft = torch.stft(audio, 400, 160, window=torch.hann_window(400), return_complex=True)
        mag = stft[..., :-1].abs() ** 2
        log_spec = torch.clamp(self.whisper_filters @ mag, min=1e-10).log10()
        log_spec = torch.maximum(log_spec, log_spec.max() - 8.0)
        return ((log_spec + 4.0) / 4.0).unsqueeze(0)

    def tokens(self, wav16: np.ndarray) -> np.ndarray:
        if wav16.size / SR16 > 30:
            raise ValueError('speech tokenizer 只支持 <= 30s 的音频')
        feat = self._whisper_log_mel(wav16)
        out = self.sess.run(None, {self.inputs[0]: feat.numpy(),
                                   self.inputs[1]: np.array([feat.shape[2]], dtype=np.int32)})[0]
        return np.asarray(out, dtype=np.int64).reshape(-1)

    # ---------------------------------------------------------------- mel
    def feat(self, wav24: np.ndarray) -> torch.Tensor:
        """Compute the Matcha-compatible 24 kHz prompt features shaped (1, T, 80)."""
        wav = torch.from_numpy(np.ascontiguousarray(wav24, dtype=np.float32)).unsqueeze(0)
        # Reflection padding and a non-centered STFT place one mel frame every 20 ms.
        padding = (MEL_FFT - MEL_HOP) // 2
        padded = torch.nn.functional.pad(wav, (padding, padding), mode="reflect")
        spectrum = torch.stft(padded, MEL_FFT, hop_length=MEL_HOP, window=self.prompt_window,
                              center=False, return_complex=True)
        amplitude = (torch.view_as_real(spectrum).square().sum(dim=-1) + 1e-9).sqrt()
        mel = self.prompt_filters @ amplitude
        return mel.clamp_min(1e-5).log().transpose(1, 2)

    # ---------------------------------------------------------------- 组合
    def __call__(self, wav16: np.ndarray, max_sec: float = 10.0, position: str = 'head',
                 wav24: Optional[np.ndarray] = None) -> Tuple[np.ndarray, torch.Tensor]:
        """取源语音的开头（head）或结尾（tail）最多 max_sec 秒，返回成对的 (tokens, feat)。

        `wav24`：同一段源语音的 24kHz 版本（从原文件直接重采样，保留 8kHz 以上频段）；
        缺省时由 16kHz 上采样（高频为空，flow 会把输出也做「闷」）。
        """
        import torchaudio
        if wav24 is None:
            wav24 = torchaudio.functional.resample(
                torch.from_numpy(np.ascontiguousarray(wav16, dtype=np.float32)), SR16, SR24).numpy()
        sec = min(float(max_sec), wav16.size / SR16) if max_sec and max_sec > 0 else wav16.size / SR16
        n16, n24 = int(sec * SR16), int(sec * SR24)
        c16, c24 = (wav16[:n16], wav24[:n24]) if position == 'head' else (wav16[-n16:], wav24[-n24:])
        tok, feat = self.tokens(c16), self.feat(c24)
        m = min(feat.size(1) // TOKEN_MEL_RATIO, tok.size)
        return tok[:m], feat[:, :m * TOKEN_MEL_RATIO]


def load_wav24(path: str, max_sec: Optional[float] = None) -> np.ndarray:
    """原文件 -> 24kHz 单声道（给 prompt mel 用）。"""
    import soundfile as sf
    import torchaudio
    wav, sr = sf.read(path, dtype='float32', always_2d=False)
    if wav.ndim > 1:
        wav = wav.mean(axis=-1)
    if sr != SR24:
        wav = torchaudio.functional.resample(torch.from_numpy(np.ascontiguousarray(wav)), sr, SR24).numpy()
    if max_sec is not None:
        wav = wav[:int(max_sec * SR24)]
    return np.ascontiguousarray(wav, dtype=np.float32)
