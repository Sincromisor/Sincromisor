"""共通JSONLログ設定で日本語解析サービスのHTTPサーバーを起動する。"""

import logging
import logging.config
from logging import Logger

import uvicorn
from fastapi import FastAPI
from japanese_analyzer.analyzer import VoiceVoxStandardAnalyzer
from japanese_analyzer.models import JapaneseAnalyzerProcessArgument
from japanese_analyzer.query_api import create_analyzer_app
from japanese_analyzer.voicevox_client import (
    VoiceVoxEndpoint,
    VoiceVoxEndpointResolver,
    VoiceVoxQueryClient,
)
from setproctitle import setproctitle
from sincro_config import SincromisorLoggerConfig


class JapaneseAnalyzerProcess:
    """単体起動設定からVOICEVOX接続境界とFastAPIアプリを組み立てて実行する。"""

    def __init__(
        self,
        args: JapaneseAnalyzerProcessArgument,
        *,
        endpoint_resolver: VoiceVoxEndpointResolver | None = None,
    ) -> None:
        """起動設定とVOICEVOX接続先リゾルバーを保持する。"""
        self._logger: Logger = logging.getLogger("sincro." + self.__class__.__name__)
        self._logger.info("===== Starting JapaneseAnalyzerProcess =====")
        self._args = args
        static_endpoint = VoiceVoxEndpoint(
            host=args.voicevox_host,
            port=args.voicevox_port,
        )
        # 単体起動では起動設定の固定接続先を返し、後続でConsul解決へ差し替えられるようにする。
        self._endpoint_resolver: VoiceVoxEndpointResolver = endpoint_resolver or (
            lambda: static_endpoint
        )

    def create_app(self) -> FastAPI:
        """標準解析バックエンドとFastAPIアプリを組み立てる。"""
        client = VoiceVoxQueryClient(
            endpoint_resolver=self._endpoint_resolver,
            connect_timeout=self._args.voicevox_connect_timeout,
            read_timeout=self._args.voicevox_read_timeout,
        )
        analyzer = VoiceVoxStandardAnalyzer(client=client, ready=True)
        return create_analyzer_app(analyzer=analyzer, close_on_shutdown=True)

    def start(self) -> None:
        """Uvicornを起動し、共通JSONLログ設定を維持したまま要求を待ち受ける。"""
        try:
            uvicorn.run(
                self.create_app(),
                host=self._args.host,
                port=self._args.port,
                log_config=None,
            )
        except KeyboardInterrupt:
            pass


def main() -> None:
    """コマンド起動時だけプロセス名、引数検証、共通JSONLログを設定する。"""
    setproctitle("JapaneseAnalyzer")
    args = JapaneseAnalyzerProcessArgument.argparse()
    logging.config.dictConfig(
        SincromisorLoggerConfig.generate(
            log_file=args.log_file,
            stdout=True,
            probe_service="JapaneseAnalyzer",
        ),
    )
    JapaneseAnalyzerProcess(args=args).start()


if __name__ == "__main__":
    main()
