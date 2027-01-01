"""共通JSONL設定でHTTP状態確認と音声パイプラインのWebSocket境界を起動する。"""

import asyncio
import logging
import logging.config
from logging import Logger
from typing import TYPE_CHECKING

import uvicorn
from fastapi import FastAPI, WebSocket
from fastapi.responses import JSONResponse
from setproctitle import setproctitle
from sincro_config import ServiceDiscoveryReporter, SincromisorLoggerConfig
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import SpeechExtractorInitializeRequest
from speech_extractor.models import SpeechExtractorProcessArgument
from starlette.websockets import WebSocketState

if TYPE_CHECKING:
    from speech_extractor.SpeechExtractor import SpeechExtractorWorker


class SpeechExtractorProcess:
    """サービス発見と接続数を管理し、接続処理の失敗を本文なしで記録する。"""

    def __init__(self, args: SpeechExtractorProcessArgument) -> None:
        """検証済み起動設定を保持し、接続数を初期化する。"""
        self.__logger: Logger = logging.getLogger("sincro." + self.__class__.__name__)
        self.__logger.info("===== Starting SpeechExtractorProcess =====")
        self.__args: SpeechExtractorProcessArgument = args
        self.__vad_onset = args.vad_onset
        self.__sessions: int = 0

    def start(self) -> None:
        """発見登録後にAPIを起動し、Uvicornでも共通ログ設定を維持する。"""
        from speech_extractor.SpeechExtractor import SpeechExtractorWorker

        if not self.__args.consul_agent_host or not self.__args.consul_agent_port:
            raise RuntimeError(
                "Consul agent is not set. Service discovery will not be available.",
            )
        self.sd_reporter: ServiceDiscoveryReporter = ServiceDiscoveryReporter(
            worker_type="SpeechExtractor",
            consul_host=self.__args.consul_agent_host,
            consul_port=self.__args.consul_agent_port,
            public_bind_host=self.__args.public_bind_host,
            public_bind_port=self.__args.public_bind_port,
        )

        SpeechExtractorWorker.setup_model()
        try:
            self.sd_reporter.start()
            uvicorn.run(
                self.create_app(SpeechExtractorWorker),
                host=self.__args.host,
                port=self.__args.port,
                log_config=None,
            )
        except KeyboardInterrupt:
            pass
        finally:
            SpeechExtractorWorker.close_model()

    def create_app(self, worker: type[SpeechExtractorWorker]) -> FastAPI:
        """モデルを準備済みのワーカーで抽出経路を作る。モデルの生存期間はstartが管理する。"""
        app = FastAPI()

        @app.get("/api/v1/SpeechExtractor/statuses")
        async def get_status() -> JSONResponse:
            """監視へ処理種別と現在の接続数だけを返す。"""
            return JSONResponse(
                {"worker_type": "SpeechExtractor", "sessions": self.__sessions}
            )

        @app.websocket("/api/v1/SpeechExtractor/extract")
        async def websocket_chat_endpoint(
            ws: WebSocket, max_silence_ms: int = 600
        ) -> None:
            """初期化要求から会話IDを保持し、抽出接続の終了を一度記録する。"""
            diagnostic = WebSocketDiagnostics(self.__logger)
            diagnostic.start()
            self.__sessions += 1
            try:
                with diagnostic.operation("accept"):
                    await ws.accept()
                with diagnostic.operation("receive"):
                    pack = await ws.receive_bytes()
                with diagnostic.operation("decode"):
                    speRequest = SpeechExtractorInitializeRequest.from_msgpack(
                        pack=pack
                    )
                if speRequest.voice_sample_bytes != 2:
                    raise ValueError("Extractor requires signed 16-bit PCM")
                diagnostic.ids = {"session_id": speRequest.session_id}
                speechExtractor = worker(
                    session_id=speRequest.session_id,
                    voice_channels=speRequest.voice_channels,
                    voice_sampling_rate=speRequest.voice_sampling_rate,
                    start_speech_id=speRequest.start_speech_id,
                    sequence_offset=speRequest.sequence_offset,
                )
                await speechExtractor.extract(
                    ws=ws,
                    max_silence_ms=max_silence_ms,
                    diagnostic=diagnostic,
                    vad_onset=self.__vad_onset,
                )
            except asyncio.CancelledError as error:
                diagnostic.finish(error)
                raise
            except Exception as error:  # noqa: BLE001  # reason: 接続境界で安全な原因を記録し、他接続へ例外を波及させない。
                diagnostic.finish(error)
            else:
                diagnostic.finish()
            finally:
                self.__sessions -= 1
                # 切断済みの接続は再度closeせず、後始末の失敗も主原因と別に記録する。
                if (
                    ws.client_state != WebSocketState.DISCONNECTED
                    and ws.application_state != WebSocketState.DISCONNECTED
                ):
                    try:
                        await ws.close()
                    except Exception as error:  # noqa: BLE001  # reason: 接続境界で安全な原因を記録し、他接続へ例外を波及させない。
                        diagnostic.cleanup_failed(error)

        return app


def main() -> None:
    """コマンドから起動するときだけプロセス名・引数・ログを設定する。"""
    setproctitle("SPExtractor")

    args: SpeechExtractorProcessArgument = SpeechExtractorProcessArgument.argparse()
    logging.config.dictConfig(
        SincromisorLoggerConfig.generate(
            log_file=args.log_file, stdout=True, probe_service="SpeechExtractor"
        ),
    )
    SpeechExtractorProcess(args=args).start()


if __name__ == "__main__":
    main()
