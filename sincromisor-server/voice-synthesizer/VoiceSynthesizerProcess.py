"""共通JSONL設定でHTTP状態確認と音声パイプラインのWebSocket境界を起動する。"""

import asyncio
import logging
import logging.config
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from logging import Logger
from typing import TYPE_CHECKING

import uvicorn
from fastapi import FastAPI, WebSocket
from fastapi.responses import JSONResponse
from setproctitle import setproctitle
from sincro_config import (
    ServiceDescription,
    ServiceDiscoveryReferrer,
    ServiceDiscoveryReporter,
    SincromisorLoggerConfig,
)
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from starlette.websockets import WebSocketState
from voice_synthesizer.backpressure_websocket import BackpressureWebSocketProtocol
from voice_synthesizer.cache_writer import VoiceCacheWriter
from voice_synthesizer.models import VoiceSynthesizerProcessArgument

if TYPE_CHECKING:
    from voice_synthesizer.VoiceSynthesizer import VoiceSynthesizerWorker


class VoiceSynthesizerProcess:
    """サービス発見と接続数を管理し、接続処理の失敗を本文なしで記録する。"""

    def __init__(self, args: VoiceSynthesizerProcessArgument) -> None:
        """検証済み起動設定を保持し、接続数を初期化する。"""
        self.__logger: Logger = logging.getLogger("sincro." + self.__class__.__name__)
        self.__logger.info("===== Starting VoiceSynthesizerProcess =====")
        self.__args: VoiceSynthesizerProcessArgument = args
        self.__sessions: int = 0

    def start(self) -> None:
        """発見登録後にAPIを起動し、Uvicornでも共通ログ設定を維持する。"""
        from voice_synthesizer.VoiceSynthesizer import VoiceSynthesizerWorker

        if not self.__args.consul_agent_host or not self.__args.consul_agent_port:
            raise RuntimeError(
                "Consul agent is not set. Service discovery will not be available.",
            )

        referrer = ServiceDiscoveryReferrer(
            consul_agent_host=self.__args.consul_agent_host,
            consul_agent_port=self.__args.consul_agent_port,
        )
        self.sd_reporter: ServiceDiscoveryReporter = ServiceDiscoveryReporter(
            worker_type="VoiceSynthesizer",
            consul_host=self.__args.consul_agent_host,
            consul_port=self.__args.consul_agent_port,
            public_bind_host=self.__args.public_bind_host,
            public_bind_port=self.__args.public_bind_port,
        )
        self.sd_reporter.start()

        try:
            uvicorn.run(
                self.create_app(referrer, VoiceSynthesizerWorker, VoiceCacheWriter),
                host=self.__args.host,
                port=self.__args.port,
                log_config=None,
                ws=BackpressureWebSocketProtocol,
            )
        except KeyboardInterrupt:
            pass

    def create_app(
        self,
        referrer: ServiceDiscoveryReferrer,
        worker_factory: type[VoiceSynthesizerWorker],
        writer_factory: type[VoiceCacheWriter],
    ) -> FastAPI:
        """接続ごとのワーカーと全接続が共有する保存処理を組み立て、アプリ終了時に保存を完了する。"""
        cache_writer: VoiceCacheWriter | None = None

        @asynccontextmanager
        async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
            """接続回収後に保存キューを完了し、最後にサービス所有クライアントを閉じる。"""
            try:
                yield
            finally:
                if cache_writer is not None:
                    await asyncio.to_thread(cache_writer.close)

        app: FastAPI = FastAPI(lifespan=lifespan)

        @app.get("/api/v1/VoiceSynthesizer/statuses")
        async def get_status() -> JSONResponse:
            """監視へ処理種別と現在の接続数だけを返す。"""
            return JSONResponse(
                {"worker_type": "VoiceSynthesizer", "sessions": self.__sessions}
            )

        @app.websocket("/api/v1/VoiceSynthesizer/synthesize")
        async def websocket_chat_endpoint(ws: WebSocket) -> None:
            """接続単位の診断と後始末を所有し、要求処理の主原因を保持する。"""
            nonlocal cache_writer
            # 本文を持つ要求の処理はワーカーへ委ね、ここでは接続の生存期間を管理する。
            diagnostic = WebSocketDiagnostics(self.__logger)
            diagnostic.start()
            self.__sessions += 1
            voice_synthesizer: VoiceSynthesizerWorker | None = None
            try:
                redis_description: ServiceDescription | None = (
                    referrer.get_random_worker(worker_type="SincroRedis")
                )
                if redis_description is None:
                    raise RuntimeError("No SincroRedis worker found.")
                s3_description: ServiceDescription | None = referrer.get_random_worker(
                    worker_type="SincroS3"
                )
                if s3_description is None:
                    raise RuntimeError("No SincroS3 worker found.")
                voicevox_description: ServiceDescription | None = (
                    referrer.get_random_worker(worker_type="SincroVoiceVox")
                )
                if voicevox_description is None:
                    raise RuntimeError("No SincroVoiceVox worker found.")
                # 最初の接続で発見した保存先へ専用接続を作り、以後はサービス内で共有する。
                # 接続ごとの読取クライアントは背景保存へ貸し出さない。
                if cache_writer is None:
                    cache_writer = writer_factory(
                        redis_host=redis_description.service_address,
                        redis_port=redis_description.service_port,
                        s3_host=s3_description.service_address,
                        s3_port=s3_description.service_port,
                        s3_access_key=self.__args.s3_access_key,
                        s3_secret_key=self.__args.s3_secret_key,
                    )
                with diagnostic.operation("accept"):
                    await ws.accept()
                voice_synthesizer = worker_factory(
                    voicevox_host=voicevox_description.service_address,
                    voicevox_port=voicevox_description.service_port,
                    voicevox_style_id=self.__args.voicevox_default_style_id,
                    redis_host=redis_description.service_address,
                    redis_port=redis_description.service_port,
                    s3_host=s3_description.service_address,
                    s3_port=s3_description.service_port,
                    s3_access_key=self.__args.s3_access_key,
                    s3_secret_key=self.__args.s3_secret_key,
                    cache_writer=cache_writer,
                    analyzer_referrer=referrer
                    if self.__args.query_source == "japanese_analyzer"
                    else None,
                    analyzer_config=self.__args.analyzer_client_config()
                    if self.__args.query_source == "japanese_analyzer"
                    else None,
                )
                await voice_synthesizer.communicate(ws=ws, diagnostic=diagnostic)
            except asyncio.CancelledError as error:
                diagnostic.finish(error)
                raise
            except Exception as error:  # noqa: BLE001  # reason: 接続境界で安全な原因を記録し、他接続へ例外を波及させない。
                diagnostic.finish(error)
            else:
                diagnostic.finish()
            finally:
                if voice_synthesizer is not None:
                    try:
                        voice_synthesizer.close()
                    except Exception as error:  # noqa: BLE001  # reason: 接続境界で安全な原因を記録し、他接続へ例外を波及させない。
                        diagnostic.cleanup_failed(error)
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
    setproctitle("VSynthesizer")

    args: VoiceSynthesizerProcessArgument = VoiceSynthesizerProcessArgument.argparse()
    logging.config.dictConfig(
        SincromisorLoggerConfig.generate(
            log_file=args.log_file, stdout=True, probe_service="VoiceSynthesizer"
        ),
    )
    VoiceSynthesizerProcess(args=args).start()


if __name__ == "__main__":
    main()
