"""共有CPUモデルから発話固有の復号状態を作り、確定時だけ辞書補正する。"""

from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path
from traceback import clear_frames
from typing import TYPE_CHECKING, Protocol

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor

from .tinyasr_model import DEFAULT_BEAM_SIZE, DEFAULT_THREADS, TinyASRModel

if TYPE_CHECKING:
    from .caption import CaptionModel


class _Decoder(Protocol):
    """一発話の差分PCMと復号状態を扱う。"""

    def decode(self, pcm: bytes, *, final: bool) -> str: ...
    def close(self) -> None: ...


class _KodamaDecoder:
    def __init__(self, model: CaptionModel) -> None:
        from .caption import caption_decoder

        self._decode: Callable[[bytes, bool], str] | None = caption_decoder(model)

    def decode(self, pcm: bytes, *, final: bool) -> str:
        if self._decode is None:
            raise RuntimeError("Recognition decoder is closed")
        return self._decode(pcm, final)

    def close(self) -> None:
        self._decode = None


class CPURecognizer:
    """NeMo版のCPU暫定認識が利用するKodamaモデルを共有する。"""

    def __init__(self, model_directory: Path, dictionary: ProperNounDictionary) -> None:
        # CPU単独サービスでKodamaの依存をロードしないよう、GPU暫定用の入口でのみ読み込む。
        from .caption import CaptionModel

        self.model = CaptionModel(model_directory)
        self.post_processor = RecognizerPostProcessor(dictionary)

    def new_session(self) -> CPUSession:
        """接続固有の発話ごとの復号状態を作る。"""
        return CPUSession(
            lambda: _KodamaDecoder(self.model), self.post_processor, "kodama"
        )


class TinyASRRecognizer:
    """CPU認識サービスの共有モデルと読み取り専用辞書を所有する。"""

    def __init__(
        self,
        model_directory: Path,
        dictionary: ProperNounDictionary,
        *,
        threads: int = DEFAULT_THREADS,
        beam: int = DEFAULT_BEAM_SIZE,
    ) -> None:
        self.model = TinyASRModel(model_directory, threads=threads, beam=beam)
        self.post_processor = RecognizerPostProcessor(dictionary)

    def new_session(self) -> CPUSession:
        """実行器に初回認識を委ね、発話ごとのネイティブセッションを遅延生成する。"""
        return CPUSession(self.model.new_session, self.post_processor, "tinyasr")

    def close(self) -> None:
        """実行器が全接続の処理を回収した後に共有モデルを解放する。"""
        self.model.close()


class CPUSession:
    """累積PCMの未処理末尾だけを逐次復号へ渡す。保存は共通実行器に委ねる。"""

    def __init__(
        self,
        create_decoder: Callable[[], _Decoder],
        post_processor: RecognizerPostProcessor,
        model_name: str,
    ) -> None:
        self._create_decoder = create_decoder
        self.post_processor = post_processor
        self._model_name = model_name
        self._decoder: _Decoder | None = None
        self._closed = False
        self.processed_samples = 0

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """空の暫定仮説も応答する。認識失敗時は直前字幕を返さず例外を伝える。"""
        if self._closed:
            raise RuntimeError("Recognition session is closed")
        try:
            if self._decoder is None:
                self._decoder = self._create_decoder()
            text = self._decoder.decode(
                request.voice[self.processed_samples :].tobytes(),
                final=request.confirmed,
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
            # 戻った復号フレームを掃除し、接続失敗時に未確定状態を直ちに解放する。
            clear_frames(error.__traceback__)
            self.close()
            raise
        finally:
            if request.confirmed:
                self._release_utterance()
            del request

    def _release_utterance(self) -> None:
        # 確定・切断時は発話の復号器を閉じ、次の発話までネイティブ状態を保持しない。
        decoder, self._decoder = self._decoder, None
        self.processed_samples = 0
        if decoder is not None:
            decoder.close()

    def close(self) -> None:
        """切断した接続の発話状態を解放し、以後の認識を拒否する。"""
        self._closed = True
        self._release_utterance()

    def _correct(self, result: SpeechRecognizerResult) -> dict[str, object] | None:
        """確定文へ読み一致による表層補正を適用する。"""
        if not self.post_processor.enabled:
            return None
        corrected = self.post_processor.apply(result.result)
        result.result = list(corrected.corrected_result)
        return {
            **asdict(corrected),
            "decode_path": "baseline",
            "model": self._model_name,
        }
