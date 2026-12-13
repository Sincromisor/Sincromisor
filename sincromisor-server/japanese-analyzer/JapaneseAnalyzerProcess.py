"""共通JSONLログ設定で日本語解析サービスのHTTPサーバーを起動する。"""

import logging
import logging.config
from collections.abc import Callable
from logging import Logger
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from japanese_analyzer.analyzer import QueryAnalyzer, VoiceVoxStandardAnalyzer
from japanese_analyzer.mecari.assets import MECARI_MODEL_RELEASE, sha256_file
from japanese_analyzer.mecari.runtime import MecariRuntime
from japanese_analyzer.mecari_analyzer import MecariQueryAnalyzer
from japanese_analyzer.models import JapaneseAnalyzerProcessArgument
from japanese_analyzer.query_api import create_analyzer_app
from japanese_analyzer.reading_dictionary import ReadingDictionary
from japanese_analyzer.voicevox_client import (
    VoiceVoxEndpoint,
    VoiceVoxEndpointResolver,
    VoiceVoxQueryClient,
)
from setproctitle import setproctitle
from sincro_config import (
    ServiceDiscoveryReferrer,
    ServiceDiscoveryReporter,
    SincromisorLoggerConfig,
)


def _safe_model_digest(model_path: Path) -> str:
    """モデルファイルが存在すればSHA-256先頭計算用のダイジェストを返し、不在時は固定語を返す。"""
    if not model_path.is_file():
        return "unloaded"
    try:
        return sha256_file(model_path)
    except OSError:
        return "unloaded"


class JapaneseAnalyzerProcess:
    """起動設定から解析バックエンドとFastAPIアプリを組み立てて実行する。"""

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
        self._reporter: ServiceDiscoveryReporter | None = None
        if args.consul_agent_host is not None:
            # 登録と探索は同じエージェントを使う。設定不足は引数検証で拒否済み。
            assert args.consul_agent_port is not None
            assert args.public_bind_host is not None
            self._reporter = ServiceDiscoveryReporter(
                worker_type="JapaneseAnalyzer",
                consul_host=args.consul_agent_host,
                consul_port=args.consul_agent_port,
                public_bind_host=args.public_bind_host,
                public_bind_port=args.public_bind_port or args.port,
            )
            referrer = ServiceDiscoveryReferrer(
                args.consul_agent_host, args.consul_agent_port
            )

            def resolve() -> VoiceVoxEndpoint | None:
                """再作成後のIPへ追随し、正常な候補がなければAPIへ解決失敗を伝える。"""
                worker = referrer.get_random_worker(worker_type="SincroVoiceVox")
                if worker is None:
                    return None
                return VoiceVoxEndpoint(worker.service_address, worker.service_port)

            self._endpoint_resolver = endpoint_resolver or resolve
        else:
            endpoint = VoiceVoxEndpoint(args.voicevox_host, args.voicevox_port)
            self._endpoint_resolver = endpoint_resolver or (lambda: endpoint)

    def _build_analyzer(
        self, client: VoiceVoxQueryClient
    ) -> tuple[QueryAnalyzer, Callable[[], None] | None]:
        """設定された解析方式に応じたバックエンドと起動時フックを組み立てる。"""
        dictionary = ReadingDictionary.load_from_csv_safe(
            self._args.proper_noun_dictionary,
            self._logger,
        )
        if self._args.analyzer_mode == "voicevox":
            return VoiceVoxStandardAnalyzer(
                client=client,
                dictionary=dictionary,
                enable_normalization_rules=self._args.normalization_rules,
            ), None

        # mecari方式の必須パスはJapaneseAnalyzerProcessArgumentのmodel_validatorで検証済み。
        if self._args.mecari_worker is None or self._args.mecari_model is None:
            raise ValueError("mecari_worker and mecari_model are required.")

        worker_path = Path(self._args.mecari_worker)
        model_path = Path(self._args.mecari_model)
        runtime = MecariRuntime(
            worker_binary=worker_path,
            model_path=model_path,
            model_version=MECARI_MODEL_RELEASE,
            startup_timeout=self._args.mecari_startup_timeout,
            request_timeout=self._args.mecari_request_timeout,
        )
        analyzer = MecariQueryAnalyzer(
            runtime=runtime,
            client=client,
            model_version=MECARI_MODEL_RELEASE,
            model_digest=_safe_model_digest(model_path),
            dictionary=dictionary,
            enable_normalization_rules=self._args.normalization_rules,
        )
        # HTTP受付開始と同時にモデル読込みを進め、準備完了前はstatusesで503を返す。
        return analyzer, analyzer.start_async

    def create_app(self) -> FastAPI:
        """選択された解析バックエンドとFastAPIアプリを組み立てる。"""
        client = VoiceVoxQueryClient(
            endpoint_resolver=self._endpoint_resolver,
            connect_timeout=self._args.voicevox_connect_timeout,
            read_timeout=self._args.voicevox_read_timeout,
        )
        analyzer, on_startup = self._build_analyzer(client)
        return create_analyzer_app(
            analyzer=analyzer,
            close_on_shutdown=True,
            on_startup=on_startup,
        )

    def start(self) -> None:
        """Uvicornを起動し、共通JSONLログ設定を維持したまま要求を待ち受ける。"""
        app = self.create_app()
        if self._reporter is not None:
            # 登録更新と終了時の全ID解除は共通レポーターに委ねる。
            self._reporter.start()
        try:
            uvicorn.run(
                app,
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
