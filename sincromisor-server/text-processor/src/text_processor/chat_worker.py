"""チャットバックエンド共通の句分割・TTFT計測・投機制御を担うワーカー基盤。

TextProcessorWorkerのWebSocket受信・取消制御と、個別バックエンドのChatBackendClientを接続する。
句単位配信（SpeechPhrases）と正常終端時のみの確定送信をここへ集約し、バックエンド差分を
クライアントアダプタ側へ閉じ込める。
"""

from collections.abc import AsyncGenerator, Callable
from contextlib import aclosing

from fastapi import WebSocket
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import TextProcessorRequest, TextProcessorResult

from .chat_backend import ChatBackendClient, ChatTurnInput
from .speech_phrases import SpeechPhrases
from .TextProcessor.TextProcessorWorker import TextProcessorWorker


class ChatTextProcessorWorker(TextProcessorWorker):
    """任意のChatBackendClientを共通WebSocket取消構造で実行するチャットワーカー。"""

    def __init__(self, chat_client: ChatBackendClient) -> None:
        """使用するチャットクライアントを保持し、投機的生成の対応可否を同期する。"""
        super().__init__()
        self.chat_client: ChatBackendClient = chat_client
        # クライアント側の宣言に従い、副作用を持つworker等では暫定投機要求を自動で抑止する。
        self.supports_speculative = chat_client.supports_speculative

    async def communicate(
        self, ws: WebSocket, diagnostic: WebSocketDiagnostics | None = None
    ) -> None:
        """受信・生成処理の回収後に、接続内で所有するクライアント資源を閉じる。"""
        diagnostic = diagnostic or WebSocketDiagnostics(self.logger)
        processing_finished = False
        try:
            async with self.chat_client:
                try:
                    await super().communicate(ws, diagnostic=diagnostic)
                finally:
                    processing_finished = True
        except Exception as error:
            # クライアントの後始末失敗は接続処理の主原因と分け、既存の回収順序を保つ。
            if processing_finished and error is not diagnostic.error:
                diagnostic.cleanup_failed(error)
                if diagnostic.error is not None:
                    raise diagnostic.error
                return
            raise

    async def _commit_speculative(self, request: TextProcessorRequest) -> bool:
        return await self.chat_client.commit_speculative(
            request.session_id, f"{request.session_id}:{request.attempt_id}"
        )

    async def _discard_speculative(self, request: TextProcessorRequest) -> bool:
        return await self.chat_client.discard_speculative(
            request.session_id, f"{request.session_id}:{request.attempt_id}"
        )

    async def process_speculative_async(
        self,
        request: TextProcessorRequest,
        *,
        speculative_id: str,
        on_response_started: Callable[[], None],
    ) -> AsyncGenerator[TextProcessorResult]:
        """投機要求としてspeculative_idと開始通知フック付きでストリームを実行する。"""
        async with aclosing(
            self._stream_turn(
                request,
                speculative_id=speculative_id,
                on_response_started=on_response_started,
            )
        ) as responses:
            async for response in responses:
                yield response

    async def process_async(
        self,
        request: TextProcessorRequest,
    ) -> AsyncGenerator[TextProcessorResult]:
        """自然な句を送り、成功したストリーム終端後だけ保留末尾と確定結果を渡す。"""
        async with aclosing(self._stream_turn(request)) as responses:
            async for response in responses:
                yield response

    async def _stream_turn(
        self,
        request: TextProcessorRequest,
        *,
        speculative_id: str | None = None,
        on_response_started: Callable[[], None] | None = None,
    ) -> AsyncGenerator[TextProcessorResult]:
        response = TextProcessorResult.from_request(
            message_type=self.message_type,
            speaker_id=self.speaker_id,
            speaker_name=self.speaker_name,
            request=request,
        )
        phrases = SpeechPhrases()
        turn = ChatTurnInput.from_request(
            request,
            speculative_id=speculative_id,
            on_response_started=on_response_started,
        )
        async with aclosing(self.chat_client.stream_turn(turn)) as texts:
            async for text in texts:
                if text:
                    self._mark_first_token()
                for sentence in phrases.feed(text):
                    if response.append_response_message(sentence):
                        yield response
        # 異常・取消・送信失敗で抜けた場合は、保留中の短い句も履歴も確定しない。
        if phrases.pending and response.append_response_message(phrases.pending):
            yield response
        response.finalize()
        yield response
