"""CPUモデルの準備後にConsul登録とAPIを起動し、終了時は推論・保存の順に回収する。"""

import logging
import logging.config
from functools import partial

import uvicorn
from setproctitle import setproctitle
from sincro_config import (
    ServiceDiscoveryReferrer,
    ServiceDiscoveryReporter,
    SincromisorLoggerConfig,
)
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognition_connection import MAX_REQUEST_BYTES
from sincro_recognizer.recognition_storage import RecognitionStorage
from sincro_recognizer.recognition_storage_writer import RecognitionStorageWriter
from sincro_recognizer.recognizer_app import create_recognizer_app
from sincro_recognizer.recognizer_execution import RecognizerExecution
from sincro_recognizer.recognizer_s3_client import SpeechRecognizerS3Client

from .settings import CPUSettings
from .worker import TinyASRRecognizer


def start(settings: CPUSettings) -> None:
    """保存先を接続から独立させる。CPU認識が確定した録音は実行器だけが保存する。"""
    if not settings.consul_agent_host or not settings.consul_agent_port:
        raise ValueError("Consul agent is required")
    referrer = ServiceDiscoveryReferrer(
        settings.consul_agent_host, settings.consul_agent_port
    )

    def create_s3() -> SpeechRecognizerS3Client | None:
        """保存専用スレッドから発見し、専用のHTTPプールを作る。"""
        target = referrer.get_random_worker(worker_type="SincroS3")
        if target is None or not settings.s3_access_key or not settings.s3_secret_key:
            return None
        return SpeechRecognizerS3Client(
            target.service_address,
            target.service_port,
            settings.s3_access_key,
            settings.s3_secret_key,
        )

    dictionary = ProperNounDictionary.empty()
    if settings.proper_noun_enable:
        if not settings.proper_noun_dict_path:
            raise ValueError("Enabled dictionary requires a CSV path")
        dictionary = ProperNounDictionary.load_from_csv_with_logger(
            csv_path=settings.proper_noun_dict_path,
            logger=logging.getLogger("sincro.CPURecognizer"),
        )
    storage = RecognitionStorage(
        RecognitionStorageWriter(settings.voice_log_dir or None, create_s3)
    )
    try:
        execution = RecognizerExecution(
            partial(
                TinyASRRecognizer,
                settings.model_directory,
                dictionary,
                threads=settings.threads,
                beam=settings.beam_size,
            ),
            storage,
        )
        try:
            reporter = ServiceDiscoveryReporter(
                worker_type="SpeechRecognizerCPU",
                consul_host=settings.consul_agent_host,
                consul_port=settings.consul_agent_port,
                public_bind_host=settings.public_bind_host,
                public_bind_port=settings.public_bind_port,
            )
            reporter.start()
            uvicorn.run(
                create_recognizer_app(execution, "SpeechRecognizerCPU"),
                host=settings.host,
                port=settings.port,
                log_config=None,
                ws_max_size=MAX_REQUEST_BYTES,
            )
        finally:
            execution.close()
    finally:
        storage.close()


def main() -> None:
    """起動境界で引数とログを設定する。モデルは検証済みローカル資材だけを使う。"""
    setproctitle("SPRecognizerCPU")
    settings = CPUSettings.argparse()
    logging.config.dictConfig(
        SincromisorLoggerConfig.generate(
            log_file=settings.log_file, stdout=True, probe_service="SpeechRecognizerCPU"
        )
    )
    start(settings)


if __name__ == "__main__":
    main()
