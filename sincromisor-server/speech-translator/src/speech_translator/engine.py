"""推論セッションの同期インターフェースと起動時エンジン選択。"""

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Literal

from sincro_models import SpeechTranslatorInitializeRequest

from .models.process_argument import EngineName, QuantizationMode

type ModelErrorCode = Literal["model_not_found", "invalid_config", "invalid_model"]


class ModelValidationError(RuntimeError):
    """モデル配置または設定の不備を起動時のエラー分類とともに通知する。"""

    def __init__(self, error_code: ModelErrorCode) -> None:
        super().__init__(error_code)
        self.error_code: ModelErrorCode = error_code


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
        """初期化要求に基づくセッションを作る。必要なデバイス復帰も行い、失敗時は内部資源を自ら解放する。"""

    def offload_to_cpu(self) -> bool:
        """無通信時にGPU重みをホストメモリへ退避する。退避不要なエンジンでは何もしない。"""
        return False

    def ensure_ready(self) -> bool:
        """退避中の重みを推論デバイスへ復帰する。常駐またはCPUエンジンでは何もしない。"""
        return False


def load_engine(
    name: EngineName,
    model_dir: str | None = None,
    quantization: QuantizationMode = "bf16",
) -> TranslationEngine:
    """選択したエンジンだけ読み込み、初期化の失敗は呼び出し元へ伝える。"""
    if name == "fake":
        from .fake_engine import FakeEngine

        return FakeEngine()
    from .livoice_engine import LIVoiceEngine

    return LIVoiceEngine(model_dir, quantization=quantization)
