"""共通実行器から受け取った累積PCMを、共有GPUモデルでTDT復号する。"""

import logging
from dataclasses import asdict
from pathlib import Path
from time import perf_counter
from traceback import clear_frames

import numpy as np
from sincro_config import SincromisorLoggerConfig
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor

from .recognition_log import log_recognition


class ParakeetWorker:
    """実行器が推論を直列化する。接続や発話をまたいで音声を保持しない。"""

    def __init__(self, asset: Path, dictionary: ProperNounDictionary) -> None:
        """照合済みの重みを一度だけ復元し、配布モデルのGPUとTDTを確認する。"""
        import torch
        from nemo.collections.asr.models import EncDecHybridRNNTCTCBPEModel

        model = EncDecHybridRNNTCTCBPEModel.restore_from(
            str(asset), map_location=torch.device("cuda:0")
        ).eval()
        if (
            next(model.parameters()).device.type != "cuda"
            or model.cur_decoder != "rnnt"
            or not model.decoding.durations
        ):
            raise ValueError("ParakeetのGPU上のTDT復号を確認できません")
        self.logger = logging.getLogger("sincro.ParakeetWorker")
        self.log_conversation = SincromisorLoggerConfig.conversation_enabled()
        self.model = model
        self.post_processor = RecognizerPostProcessor(dictionary)

    def new_session(self) -> ParakeetWorker:
        """復号状態は要求内で完結するため、モデルを全接続で共有する。"""
        return self

    def close(self) -> None:
        """接続終了時に解放する専用資源はない。"""

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """到着済みの全標本から字幕を作り、確定時だけ辞書補正と保存用記録を返す。"""
        start = perf_counter()
        try:
            audio = request.voice.astype(np.float32) / 32768.0
            (hypothesis,) = self.model.transcribe(
                [audio], batch_size=1, num_workers=0, verbose=False
            )
            text = (
                hypothesis
                if isinstance(hypothesis, str)
                else getattr(hypothesis, "text", None)
            )
            if not isinstance(text, str):
                raise TypeError("Parakeetの転写が文字列ではありません")
            result = SpeechRecognizerResult(
                session_id=request.session_id,
                speech_id=request.speech_id,
                sequence_id=request.sequence_id,
                start_at=request.start_at,
                confirmed=request.confirmed,
                result=[(text, None)],
            )
            trace = None
            if request.confirmed and self.post_processor.enabled:
                corrected = self.post_processor.apply(result.result)
                result.result = list(corrected.corrected_result)
                trace = {
                    **asdict(corrected),
                    "decode_path": "baseline",
                    "model": "parakeet",
                }
        except BaseException as error:
            # 失敗を実行器へ伝える際に、復号処理のフレームがGPUテンソルを保持するのを防ぐ。
            clear_frames(error.__traceback__)
            raise
        log_recognition(
            self.logger,
            result,
            int(request.voice.size),
            perf_counter() - start,
            log_conversation=self.log_conversation,
        )
        return result, trace
