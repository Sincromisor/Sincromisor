"""共有CPUモデルから接続固有の逐次認識状態を作り、確定時だけ辞書補正する。"""

from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path
from traceback import clear_frames

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor

from .caption import CaptionModel, caption_decoder


class CPURecognizer:
    """モデルと読み取り専用辞書を共有する。認識実行は共通実行器が直列化する。"""

    def __init__(self, model_directory: Path, dictionary: ProperNounDictionary) -> None:
        self.model = CaptionModel(model_directory)
        self.post_processor = RecognizerPostProcessor(dictionary)

    def new_session(self) -> CPUSession:
        """音声・接頭辞・処理済み標本数を他接続へ持ち越さない状態を返す。"""
        return CPUSession(self.model, self.post_processor)


class CPUSession:
    """累積PCMの未処理末尾だけを逐次復号へ渡す。保存は共通実行器に委ねる。"""

    def __init__(
        self, model: CaptionModel, post_processor: RecognizerPostProcessor
    ) -> None:
        self.model = model
        self.post_processor = post_processor
        self.decode: Callable[[bytes, bool], str] | None = caption_decoder(model)
        self.processed_samples = 0

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """空の暫定仮説も応答する。認識失敗時は直前字幕を返さず例外を伝える。"""
        if self.decode is None:
            raise RuntimeError("Recognition session is closed")
        try:
            text = self.decode(
                request.voice[self.processed_samples :].tobytes(), request.confirmed
            )
            self.processed_samples = request.voice.size
            result = SpeechRecognizerResult(
                session_id=request.session_id,
                speech_id=request.speech_id,
                sequence_id=request.sequence_id,
                start_at=request.start_at,
                confirmed=request.confirmed,
                result=[(text, None)],
            )
            trace = self._correct(result) if request.confirmed else None
            return result, trace
        except BaseException as error:
            # 戻った復号フレームを掃除し、接続失敗時の未確定PCMを直ちに解放する。
            clear_frames(error.__traceback__)
            self.close()
            raise
        finally:
            if request.confirmed and self.decode is not None:
                self.decode = caption_decoder(self.model)
                self.processed_samples = 0
            del request

    def close(self) -> None:
        """切断した接続の未確定PCMと接頭辞を直ちに解放する。"""
        self.decode = None
        self.processed_samples = 0

    def _correct(self, result: SpeechRecognizerResult) -> dict[str, object] | None:
        """適用可能な表層補正だけを使い、NeMo固有の再デコードは要求しない。"""
        if not self.post_processor.enabled:
            return None
        corrected = self.post_processor.apply(result.result)
        result.result = list(corrected.corrected_result)
        return {**asdict(corrected), "decode_path": "baseline", "model": "kodama"}
