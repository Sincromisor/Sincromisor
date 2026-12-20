"""共通設定とJSONLログで音声翻訳サービスを起動する。"""

import logging
import logging.config

import uvicorn
from setproctitle import setproctitle
from sincro_config import ServiceDiscoveryReporter, SincromisorLoggerConfig
from speech_translator.app import create_app
from speech_translator.engine import ModelValidationError, load_engine
from speech_translator.models.process_argument import SpeechTranslatorProcessArgument


def main() -> None:
    """エンジンを準備してから必要に応じてConsul登録し、Uvicornを起動する。"""
    setproctitle("SpeechTranslator")
    args = SpeechTranslatorProcessArgument.argparse()
    logging.config.dictConfig(
        SincromisorLoggerConfig.generate(
            log_file=args.log_file,
            stdout=True,
            probe_service="SpeechTranslator",
        )
    )
    try:
        engine = load_engine(
            args.engine, args.model_dir, quantization=args.quantization
        )
    except ModelValidationError as error:
        logging.getLogger("sincro.SpeechTranslator").error(
            "Translation model validation failed",
            extra={"error_code": error.error_code},
        )
        raise SystemExit(1) from error
    except (RuntimeError, ValueError) as error:
        logging.getLogger("sincro.SpeechTranslator").error(
            "Translation engine initialization failed: %s", args.engine
        )
        raise SystemExit(str(error)) from error
    app = create_app(
        engine,
        args.engine,
        args.busy_timeout,
        idle_offload_seconds=args.idle_offload_seconds,
    )
    if args.consul_agent_host is not None and args.public_bind_host is not None:
        # 共通レポーターはプロセス正常終了時に登録済みIDを解除する。
        ServiceDiscoveryReporter(
            worker_type="SpeechTranslator",
            consul_host=args.consul_agent_host,
            consul_port=args.consul_agent_port or 8500,
            public_bind_host=args.public_bind_host,
            public_bind_port=args.public_bind_port or args.port,
        ).start()
    try:
        uvicorn.run(
            app, host=args.host, port=args.port, log_config=None, ws_max_size=512 * 1024
        )
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
