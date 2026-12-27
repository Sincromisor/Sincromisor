"""起動設定から選択されたチャットバックエンドのクライアントとワーカーを組み立てる。

TextProcessorProcessの/chat接続境界から呼び出され、sincro単独起動を妨げずに
選択バックエンドごとの必須設定検証と実装切り替えを担う。
"""

from .chat_backend import (
    DEFAULT_CHAT_BACKEND,
    ChatBackendClient,
    ChatBackendConfigurationError,
)
from .chat_worker import ChatTextProcessorWorker
from .mastra_client import MastraClient
from .models.TextProcessorProcessArgument import TextProcessorProcessArgument
from .worker_client import (
    WorkerClient,
    WorkerClientConfig,
    validate_worker_base_url,
)


def _require_non_empty(value: str | None, error_message: str) -> str:
    """必須設定値が空・未設定なら秘密情報を含まない明示エラーで拒否する。"""
    if value is None or not value.strip():
        raise ChatBackendConfigurationError(error_message)
    return value.strip()


def create_chat_backend_client(
    args: TextProcessorProcessArgument,
) -> ChatBackendClient:
    """起動引数で指定されたバックエンド種別に応じたChatBackendClientを生成する。

    Raises:
        ChatBackendConfigurationError: 未知のバックエンド種別、または選択バックエンドに
            必要な接続設定が欠落・不正な場合。
    """
    backend = getattr(args, "chat_backend", DEFAULT_CHAT_BACKEND)
    if backend == "specialist":
        mastra_url = _require_non_empty(
            args.mastra_url,
            "Mastra URL is required for specialist chat backend.",
        )
        mastra_token = _require_non_empty(
            args.mastra_token,
            "Mastra token is required for chat mode.",
        )
        mastra_agent_id = _require_non_empty(
            args.mastra_agent_id,
            "Mastra agent ID is required for specialist chat backend.",
        )
        return MastraClient(
            base_url=mastra_url,
            api_key=mastra_token,
            agent_id=mastra_agent_id,
            backend_kind="specialist",
        )
    if backend == "family":
        mastra_url = _require_non_empty(
            args.mastra_url,
            "Mastra URL is required for family chat backend.",
        )
        mastra_token = _require_non_empty(
            args.mastra_token,
            "Mastra token is required for family chat backend.",
        )
        family_agent_id = _require_non_empty(
            args.family_agent_id,
            "Family agent ID is required for family chat backend.",
        )
        return MastraClient(
            base_url=mastra_url,
            api_key=mastra_token,
            agent_id=family_agent_id,
            backend_kind="family",
        )
    if backend == "worker":
        worker_url = validate_worker_base_url(args.worker_url)
        worker_model = _require_non_empty(
            args.worker_model,
            "Worker model is required for worker chat backend.",
        )
        worker_api_key = args.worker_api_key.strip() or None
        return WorkerClient(
            WorkerClientConfig(
                base_url=worker_url,
                model=worker_model,
                api_key=worker_api_key,
                stream_tool_progress=args.worker_stream_tool_progress,
            ),
        )
    raise ChatBackendConfigurationError(
        f"Unsupported chat backend: {backend!r}.",
    )


def create_chat_worker(
    args: TextProcessorProcessArgument,
) -> ChatTextProcessorWorker:
    """起動引数で選択されたチャットバックエンドを用いるChatTextProcessorWorkerを生成する。

    Raises:
        ChatBackendConfigurationError: 選択バックエンドの設定が不足または未対応の場合。
    """
    return ChatTextProcessorWorker(create_chat_backend_client(args))
