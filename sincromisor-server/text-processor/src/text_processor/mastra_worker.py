"""Mastra本文を既存の音声入力へ分割し、正常完了だけをチャット履歴へ確定する。"""

from collections.abc import AsyncGenerator
from contextlib import aclosing

from fastapi import WebSocket
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import TextProcessorRequest, TextProcessorResult

from .mastra_client import MastraClient
from .speech_phrases import SpeechPhrases
from .TextProcessor.TextProcessorWorker import TextProcessorWorker


class MastraTextProcessorWorker(TextProcessorWorker):
    """共通WebSocket処理の取消構造でMastraの非同期HTTPを所有する。"""

    def __init__(self, base_url: str, api_key: str, agent_id: str) -> None:
        """接続内で用いるAPI設定を保持し、会話履歴はMastraのMemoryへ委ねる。"""
        super().__init__()
        self.mastra_client = MastraClient(base_url, api_key, agent_id)

    async def communicate(
        self, ws: WebSocket, diagnostic: WebSocketDiagnostics | None = None
    ) -> None:
        """受信・生成処理の回収後に、接続内で再利用したHTTPプールを閉じる。"""
        diagnostic = diagnostic or WebSocketDiagnostics(self.logger)
        processing_finished = False
        try:
            async with self.mastra_client:
                try:
                    await super().communicate(ws, diagnostic=diagnostic)
                finally:
                    processing_finished = True
        except Exception as error:
            # HTTPプールの終了失敗は接続処理の主原因と分け、既存の回収順序を保つ。
            if processing_finished and error is not diagnostic.error:
                diagnostic.cleanup_failed(error)
                if diagnostic.error is not None:
                    raise diagnostic.error
                return
            raise

    async def process_async(
        self,
        request: TextProcessorRequest,
    ) -> AsyncGenerator[TextProcessorResult]:
        """自然な句を送り、成功したHTTP終端後だけ保留末尾と確定結果を渡す。

        表示用履歴はLLMへ再投入しない。表情コードの保持と除去は共通結果モデルへ
        委ね、送信失敗・切断時にはaclosingからHTTP読取りまで取消を伝える。
        """
        response = TextProcessorResult.from_request(
            message_type=self.message_type,
            speaker_id=self.speaker_id,
            speaker_name=self.speaker_name,
            request=request,
        )
        phrases = SpeechPhrases()
        async with aclosing(
            self.mastra_client.chat(
                request.request_message.message, request.session_id
            ),
        ) as texts:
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
