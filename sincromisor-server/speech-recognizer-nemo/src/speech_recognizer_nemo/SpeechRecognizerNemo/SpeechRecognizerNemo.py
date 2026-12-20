"""ReazonSpeechの波形に余白を加え、NeMoの仮説を本文とスコアへ変換する。"""

import numpy as np
import torch
from nemo.collections.asr.parts.utils.rnnt_utils import Hypothesis
from omegaconf import DictConfig, OmegaConf
from reazonspeech.nemo.asr import load_model
from reazonspeech.nemo.asr.audio import norm_audio, pad_audio
from reazonspeech.nemo.asr.decode import decode_hypothesis
from reazonspeech.nemo.asr.interface import (
    AudioData,
    TranscribeConfig,
    TranscribeResult,
)

from ..nemo_decoder import (
    EncodedAudio,
    NemoDecoder,
    RecognizerPrecision,
    apply_decoder_precision,
    require_cuda_bf16,
    validate_precision,
)


class SpeechRecognizerNemo(NemoDecoder):
    """NeMo / ReazonSpeech の推論呼び出しを、このサービス向けに薄く包む。"""

    # pkg/nemo-asr/src/decode.pyと同じ
    PAD_SECONDS = 0.5

    def __init__(self, *, precision: RecognizerPrecision = "bf16") -> None:
        """モデル本体を要求精度で読み込み、後段で差し替える既定のdecode設定を保持する。

        `bf16`指定時はモデル読込前にネイティブBF16対応CUDAを検証し、未対応環境で
        暗黙にFP32へ戻さない。
        """
        validated_precision = validate_precision(precision)
        if validated_precision == "int8":
            raise ValueError(
                "ReazonSpeech ('nemo') does not support precision 'int8'. "
                "Use 'bf16' or 'fp32'."
            )
        if validated_precision == "bf16":
            require_cuda_bf16()
        device = (
            torch.device("cuda:0") if torch.cuda.is_available() else torch.device("cpu")
        )
        # CPUへ一度読み込んでから必要層だけを要求精度で転送し、起動時のVRAMピークを抑える。
        self.model = load_model(device="cpu").eval()
        self.precision = validated_precision
        self.offload_ctc = False
        self.cuda_device = device if device.type == "cuda" else None
        self._offloaded_to_cpu = False
        apply_decoder_precision(
            self.model,
            validated_precision,
            device=device,
            offload_ctc=False,
        )
        self.transcribe_config: TranscribeConfig = TranscribeConfig()
        self.transcribe_config.verbose = False
        self.transcribe_config.raw_hypothesis = True
        self.default_decoding_config: DictConfig = OmegaConf.create(
            self.model.cfg.decoding
        )

    @torch.inference_mode()
    def encode(self, audio: np.ndarray) -> EncodedAudio:
        """16kHzモノラルPCMを浮動小数点振幅へ揃え、余白付き音声をエンコードする。"""
        # norm_audioとNeMoの配列入力は整数PCMの振幅を変換しない。
        # 浮動小数点の呼出元は既に正規化済みなので、二重に縮小しない。
        if audio.dtype == np.int16:
            audio = audio.astype(np.float32) / 32768.0
        org_audio = AudioData(audio, 16000)  # ty: ignore[invalid-argument-type]  # reason: upstream waveform注釈はnp.float32だが実値はndarray / 解消条件: upstream修正後
        padded = pad_audio(norm_audio(org_audio), self.PAD_SECONDS).waveform
        return self.encode_waveform(padded)

    @torch.inference_mode()
    def decode(self, encoded: EncodedAudio) -> TranscribeResult:
        """同一音声のエンコード結果を、現在のデコード設定で候補へ変換する。"""
        with self._inference(encoded[0]), self._autocast_context(encoded[0].device):
            transcribe_output = self.model.decoding.rnnt_decoder_predictions_tensor(
                encoded[0],
                encoded[1],
                return_hypotheses=True,
                partial_hypotheses=None,
            )
        if not isinstance(transcribe_output, list | tuple) or not transcribe_output:
            raise TypeError("NeMo transcribe returned an unexpected empty result.")
        hyp = transcribe_output[0]
        # beam search を使う場合でも、まずは先頭候補を decode_hypothesis へ渡して基本結果を組み立てる。
        primary_hypothesis = hyp[0] if isinstance(hyp, list) else hyp
        if not isinstance(primary_hypothesis, str | Hypothesis):
            raise TypeError("NeMo transcribe returned an unsupported hypothesis type.")
        ts_result: TranscribeResult = decode_hypothesis(self.model, primary_hypothesis)

        if self.transcribe_config.raw_hypothesis:
            # 後段で N-best 比較できるよう、生の hypothesis 配列を保持する。
            ts_result.hypothesis = hyp

        return ts_result

    def transcribe(self, audio: np.ndarray) -> TranscribeResult:
        """一要求を一回エンコード・一回デコードし、既存形式で返す。"""
        return self.decode(self.encode(audio))

    def transcribe_with_score(
        self,
        audio: np.ndarray,
    ) -> list[tuple[str, float]]:
        """認識結果を、後段で比較しやすい `(text, score)` 形式へ揃えて返す。"""
        return self.decode_with_score(self.encode(audio))

    def decode_with_score(self, encoded: EncodedAudio) -> list[tuple[str, float]]:
        """認識候補の文字列とスコアだけを返し、テンソルを結果へ持ち出さない。"""
        ts_result: TranscribeResult = self.decode(encoded)
        hypothesis = ts_result.hypothesis

        if isinstance(hypothesis, list):
            # N-best のスパイクでは Hypothesis 配列をそのまま score 付き候補列へ変換する。
            candidates: list[tuple[str, float]] = []
            for hyp in hypothesis:
                if not isinstance(hyp, Hypothesis):
                    raise TypeError("N-best hypothesis must contain Hypothesis values.")
                candidates.append((hyp.text or "", hyp.score))
            return candidates

        # 通常推論では単一 hypothesis を1件だけ返す。
        if not isinstance(hypothesis, Hypothesis):
            raise TypeError("Single hypothesis must be a Hypothesis value.")
        hyp = hypothesis
        return [(hyp.text or ts_result.text, hyp.score)]


if __name__ == "__main__":
    from pprint import pprint

    import numpy as np

    data = np.fromfile("sample02_f32le.raw", dtype=np.float32)
    nemo = SpeechRecognizerNemo()
    result: TranscribeResult = nemo.transcribe(data)
    pprint(result)

    result: list[tuple[str, int | float]] = nemo.transcribe_with_score(data)
    pprint(result)
