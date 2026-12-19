"""推論セッションの同期インターフェースと起動時エンジン選択。"""

from abc import ABC, abstractmethod
from dataclasses import dataclass

from sincro_models import SpeechTranslatorInitializeRequest

from .models.process_argument import EngineName


@dataclass(frozen=True)
class EngineOutput:
    """一推論ステップの全文と、その句に対応する24kHz s16le音声。"""

    text: str
    audio_pcm: bytes = b""


class TranslationSession(ABC):
    """単一ワーカースレッドが生成から終了まで所有する推論セッション。"""

    @abstractmethod
    def step(self, pcm: bytes) -> EngineOutput:
        """16kHz s16leの入力区間を処理し、確定済み全文と新規音声を返す。"""

    @abstractmethod
    def finish(self) -> EngineOutput:
        """残りの推論出力を確定する。"""

    @abstractmethod
    def close(self) -> None:
        """セッション固有のリソースを解放する。"""


class TranslationEngine(ABC):
    """起動中に共有するエンジン。セッション生成は排他ワーカーから呼ばれる。"""

    @abstractmethod
    def open(self, request: SpeechTranslatorInitializeRequest) -> TranslationSession:
        """初期化要求に基づくセッションを作る。失敗時は内部資源を自ら解放する。"""


def load_engine(name: EngineName, model_dir: str | None = None) -> TranslationEngine:
    """選択したエンジンだけ読み込み、未実装の本番エンジンは起動時に拒否する。"""
    if name == "fake":
        from .fake_engine import FakeEngine

        return FakeEngine()
    raise RuntimeError("LIVoice engine is not implemented")
