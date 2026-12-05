"""CPU資材と専用転写接続を準備し、API終了後にHTTP・CPU・保存の順で回収する。"""

import asyncio
import logging
import logging.config
from contextlib import ExitStack
from functools import partial

import aiohttp
import uvicorn
from setproctitle import setproctitle
from sincro_config import (
    ServiceDiscoveryReferrer,
    ServiceDiscoveryReporter,
    SincromisorLoggerConfig,
)
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognition_connection import (
    MAX_REQUEST_BYTES,
    SEND_TIMEOUT_SECONDS,
)
from sincro_recognizer.recognition_storage import RecognitionStorage
from sincro_recognizer.recognition_storage_writer import RecognitionStorageWriter
from sincro_recognizer.recognizer_app import create_recognizer_app
from sincro_recognizer.recognizer_execution import RecognizerExecution
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor
from sincro_recognizer.recognizer_s3_client import SpeechRecognizerS3Client
from speech_recognizer_cpu.worker import CPURecognizer

from .execution import GemmaExecution, GemmaResources
from .settings import GemmaSettings
from .transcription import GemmaTranscriber


def prepare_storage(settings: GemmaSettings) -> RecognitionStorage:
    """確定結果の保存先を独立スレッドで発見する。補助CPUには保存担当を渡さない。"""
    if not settings.consul_agent_host or not settings.consul_agent_port:
        raise ValueError("Consul agent is required")
    referrer = ServiceDiscoveryReferrer(
        settings.consul_agent_host, settings.consul_agent_port
    )

    def create_s3() -> SpeechRecognizerS3Client | None:
        """HTTPプールと認証情報は共有保存担当だけが所有する。"""
        target = referrer.get_random_worker(worker_type="SincroS3")
        if target is None or not settings.s3_access_key or not settings.s3_secret_key:
            return None
        return SpeechRecognizerS3Client(
            target.service_address,
            target.service_port,
            settings.s3_access_key,
            settings.s3_secret_key,
        )

    return RecognitionStorage(
        RecognitionStorageWriter(settings.voice_log_dir or None, create_s3)
    )


def prepare_dictionary(settings: GemmaSettings) -> ProperNounDictionary:
    """確定Gemma転写にだけ適用する辞書を検証する。設定の欠落を黙って無効化しない。"""
    if not settings.proper_noun_enable:
        return ProperNounDictionary.empty()
    if not settings.proper_noun_dict_path:
        raise ValueError("Enabled dictionary requires a CSV path")
    return ProperNounDictionary.load_from_csv_with_logger(
        settings.proper_noun_dict_path, logging.getLogger("sincro.GemmaRecognizer")
    )


async def serve(settings: GemmaSettings) -> None:
    """接続回収後に共有資源を閉じる。途中の初期化失敗でも作成済み資源を解放する。"""
    if not settings.consul_agent_host or not settings.consul_agent_port:
        raise ValueError("Consul agent is required")
    correction = RecognizerPostProcessor(prepare_dictionary(settings))
    with ExitStack() as cleanup:
        storage = prepare_storage(settings)
        cleanup.callback(storage.close)
        cpu = RecognizerExecution(
            partial(
                CPURecognizer, settings.model_directory, ProperNounDictionary.empty()
            )
        )
        cleanup.callback(cpu.close)
        async with aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=settings.transcription_timeout),
            connector=aiohttp.TCPConnector(limit=1),
            trust_env=False,
        ) as client:
            execution = GemmaExecution(
                GemmaResources(
                    cpu,
                    GemmaTranscriber(client, str(settings.transcription_url)),
                    correction,
                    storage,
                ),
                timeout_seconds=settings.transcription_timeout,
            )
            reporter = ServiceDiscoveryReporter(
                worker_type="SpeechRecognizerGemma",
                consul_host=settings.consul_agent_host,
                consul_port=settings.consul_agent_port,
                public_bind_host=settings.public_bind_host,
                public_bind_port=settings.public_bind_port,
            )
            reporter.start()
            await uvicorn.Server(
                uvicorn.Config(
                    create_recognizer_app(execution, "SpeechRecognizerGemma"),
                    host=settings.host,
                    port=settings.port,
                    log_config=None,
                    ws_max_size=MAX_REQUEST_BYTES,
                    # 送信期限までの終了猶予後は接続を取り消し、HTTPと借用音声を回収する。
                    timeout_graceful_shutdown=SEND_TIMEOUT_SECONDS,
                )
            ).serve()


def main() -> None:
    """起動境界だけで設定を読み、転写HTTPとAPIを同じイベントループへ所属させる。"""
    setproctitle("SPRecognizerGemma")
    settings = GemmaSettings.argparse()
    logging.config.dictConfig(
        SincromisorLoggerConfig.generate(
            log_file=settings.log_file,
            stdout=True,
            probe_service="SpeechRecognizerGemma",
        )
    )
    asyncio.run(serve(settings))


if __name__ == "__main__":
    main()
