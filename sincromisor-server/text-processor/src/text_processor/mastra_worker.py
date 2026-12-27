"""Mastraクライアントを共通チャットワーカーへ接続する互換ワーカーを提供する。"""

from .chat_backend import DEFAULT_CHAT_BACKEND, ChatBackendClient, ChatBackendKind
from .chat_worker import ChatTextProcessorWorker
from .mastra_client import MastraClient


class MastraTextProcessorWorker(ChatTextProcessorWorker):
    """MastraClientを所有し、共通ChatTextProcessorWorkerとして動作する互換ラッパー。"""

    supports_speculative: bool = True

    def __init__(
        self,
        base_url: str,
        api_key: str,
        agent_id: str,
        *,
        backend_kind: ChatBackendKind = DEFAULT_CHAT_BACKEND,
    ) -> None:
        """接続内で用いるMastra API設定を保持し、会話履歴はMastraのMemoryへ委ねる。"""
        client = MastraClient(
            base_url,
            api_key,
            agent_id,
            backend_kind=backend_kind,
        )
        super().__init__(client)

    @property
    def mastra_client(self) -> ChatBackendClient:
        """所有するチャットクライアントを既存の属性名で参照する。"""
        return self.chat_client

    @mastra_client.setter
    def mastra_client(self, client: ChatBackendClient) -> None:
        """既存の属性差し替えを基底のchat_clientへ同期する。"""
        self.chat_client = client
        self.supports_speculative = getattr(
            client, "supports_speculative", self.supports_speculative
        )
