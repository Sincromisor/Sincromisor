"""共通 JSONL 設定で HTTP 状態確認と音声パイプラインの WebSocket 境界を起動する。"""

import logging
import logging.config
from collections.abc import Callable
from functools import partial
from logging import Logger
from typing import TYPE_CHECKING

import uvicorn
from fastapi import FastAPI
from setproctitle import setproctitle
from sincro_config import (
    ServiceDescription,
    ServiceDiscoveryReferrer,
    ServiceDiscoveryReporter,
    SincromisorLoggerConfig,
)
from sincro_recognizer.recognition_connection import MAX_REQUEST_BYTES
from sincro_recognizer.recognizer_app import create_recognizer_app
from speech_recognizer_nemo.models import SpeechRecognizerNemoProcessArgument

if TYPE_CHECKING:
    from sincro_recognizer.recognition_storage import RecognitionStorage
    from sincro_recognizer.recognizer_execution import RecognizerExecution
    from sincro_recognizer.recognizer_s3_client import SpeechRecognizerS3Client
    from sincro_recognizer.recognizer_worker import RecognitionModel
    from speech_recognizer_nemo.partial_session import PartialRecognitionConfig


class _PrewarmTrigger:
    """CPU 暫定認識開始時に退避中 GPU モデルの先読み復帰を予約する遅延束縛トリガー。"""

    def __init__(self) -> None:
        self._execution: RecognizerExecution | None = None

    def bind(self, execution: RecognizerExecution) -> None:
        """構築済みの RecognizerExecution を束縛する。"""
        self._execution = execution

    def __call__(self) -> None:
        if self._execution is None:
            return
        if getattr(self._execution.worker, "is_offloaded_to_cpu", False):
            self._execution.schedule_prewarm()


def _offload_idle_worker(worker: RecognitionModel) -> None:
    """無通信が続いた共有 GPU モデルを単一推論スレッド上で CPU へ退避する。"""
    offload = getattr(worker, "offload_to_cpu", None)
    if callable(offload):
        offload()


def _prewarm_worker(worker: RecognitionModel) -> None:
    """CPU 退避中の共有 GPU モデルを単一推論スレッド上で CUDA へ先読み復帰する。"""
    prewarm = getattr(worker, "prewarm_on_cuda", None)
    if callable(prewarm):
        prewarm()


def _build_partial_config(
    args: SpeechRecognizerNemoProcessArgument,
    *,
    on_cpu_partial_start: Callable[[], None] | None = None,
) -> PartialRecognitionConfig:
    """暫定処理モードの設定を構築する。cpu モード時だけ Kodama モデルを検証・読込する。"""
    from pathlib import Path

    from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
    from speech_recognizer_nemo.partial_session import PartialRecognitionConfig

    create_cpu_session = None
    if args.partial_mode == "cpu":
        from speech_recognizer_cpu.worker import CPURecognizer

        # 暫定 CPU 側では辞書補正を行わず、確定 GPU 側で一括適用する。
        cpu_recognizer = CPURecognizer(
            Path(args.cpu_model_dir), ProperNounDictionary.empty()
        )
        create_cpu_session = cpu_recognizer.new_session
    return PartialRecognitionConfig(
        mode=args.partial_mode,
        min_interval_ms=args.partial_min_interval_ms,
        create_cpu_session=create_cpu_session,
        on_cpu_partial_start=(
            on_cpu_partial_start if args.partial_mode == "cpu" else None
        ),
    )


def create_worker(
    args: SpeechRecognizerNemoProcessArgument,
    *,
    on_cpu_partial_start: Callable[[], None] | None = None,
) -> RecognitionModel:
    """実行器の推論スレッドで、選択したモデルの重みと辞書だけを準備する。"""
    partial_config = _build_partial_config(
        args, on_cpu_partial_start=on_cpu_partial_start
    )
    if args.model == "parakeet":
        from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
        from speech_recognizer_nemo.confirmed_recognition import (
            ProperNounContextBiasingConfig,
            ProperNounNbestRerankingConfig,
        )
        from speech_recognizer_nemo.parakeet_asset import resolve_parakeet
        from speech_recognizer_nemo.parakeet_worker import ParakeetWorker

        dictionary = ProperNounDictionary.empty()
        if args.proper_noun_enable:
            if not args.proper_noun_dict_path:
                raise ValueError(
                    "SINCRO_RECOGNIZER_PROPER_NOUN_DICT_PATH is required when proper noun correction is enabled."
                )
            dictionary = ProperNounDictionary.load_from_csv_with_logger(
                args.proper_noun_dict_path, logging.getLogger("sincro.ParakeetWorker")
            )
        return ParakeetWorker(
            resolve_parakeet(),
            dictionary,
            ProperNounContextBiasingConfig(
                enabled=args.proper_noun_context_biasing_enable,
                beam_size=max(1, args.proper_noun_context_biasing_beam_size),
            ),
            ProperNounNbestRerankingConfig(
                enabled=args.proper_noun_nbest_enable,
                beam_size=max(1, args.proper_noun_nbest_beam_size),
                strategy="malsd_batch",
            ),
            precision=args.precision,
            partial_config=partial_config,
        )

    from speech_recognizer_nemo.SpeechRecognizerNemo import SpeechRecognizerNemoWorker

    return SpeechRecognizerNemoWorker(
        proper_noun_enable=args.proper_noun_enable,
        proper_noun_dict_path=args.proper_noun_dict_path,
        proper_noun_context_biasing_enable=args.proper_noun_context_biasing_enable,
        proper_noun_context_biasing_beam_size=args.proper_noun_context_biasing_beam_size,
        proper_noun_nbest_enable=args.proper_noun_nbest_enable,
        proper_noun_nbest_beam_size=args.proper_noun_nbest_beam_size,
        precision=args.precision,
        partial_config=partial_config,
    )


class SpeechRecognizerNemoProcess:
    """NeMo の起動・サービス発見・実行器と保存担当の終了を管理する。"""

    def __init__(self, args: SpeechRecognizerNemoProcessArgument) -> None:
        """検証済み起動設定を保持する。接続の生存期間は共通 API へ委ねる。"""
        self.__logger: Logger = logging.getLogger("sincro." + self.__class__.__name__)
        self.__logger.info("===== Starting SpeechRecognizerNemoProcess =====")
        self.__args: SpeechRecognizerNemoProcessArgument = args

    def _init_service_discovery(self) -> None:
        if not self.__args.consul_agent_host or not self.__args.consul_agent_port:
            raise RuntimeError(
                "Consul agent is not set. Service discovery will not be available.",
            )
        self.sd_referrer = ServiceDiscoveryReferrer(
            consul_agent_host=self.__args.consul_agent_host,
            consul_agent_port=self.__args.consul_agent_port,
        )
        self.sd_reporter = ServiceDiscoveryReporter(
            worker_type="SpeechRecognizer",
            consul_host=self.__args.consul_agent_host,
            consul_port=self.__args.consul_agent_port,
            public_bind_host=self.__args.public_bind_host,
            public_bind_port=self.__args.public_bind_port,
        )

    def _create_s3_client(self) -> SpeechRecognizerS3Client | None:
        """保存専用スレッドから発見し、接続と独立した HTTP プールを生成する。"""
        from sincro_recognizer.recognizer_s3_client import SpeechRecognizerS3Client

        description: ServiceDescription | None = self.sd_referrer.get_random_worker(
            worker_type="SincroS3"
        )
        if (
            description is None
            or not self.__args.s3_access_key
            or not self.__args.s3_secret_key
        ):
            return None
        return SpeechRecognizerS3Client(
            s3_host=description.service_address,
            s3_port=description.service_port,
            access_key=self.__args.s3_access_key,
            secret_key=self.__args.s3_secret_key,
        )

    def _build_execution(self, storage: RecognitionStorage) -> RecognizerExecution:
        from sincro_recognizer.recognizer_execution import RecognizerExecution

        prewarm_trigger = _PrewarmTrigger()
        on_cpu_partial = (
            prewarm_trigger if self.__args.idle_offload_seconds > 0 else None
        )
        speech_recognizer = RecognizerExecution(
            partial(
                create_worker,
                self.__args,
                on_cpu_partial_start=on_cpu_partial,
            ),
            storage=storage,
            idle_timeout_seconds=self.__args.idle_offload_seconds,
            on_idle=_offload_idle_worker,
            on_prewarm=_prewarm_worker,
        )
        prewarm_trigger.bind(speech_recognizer)
        return speech_recognizer

    def start(self) -> None:
        """発見登録後に API を起動し、Uvicorn でも共通ログ設定を維持する。"""
        from sincro_recognizer.recognition_storage import RecognitionStorage
        from sincro_recognizer.recognition_storage_writer import (
            RecognitionStorageWriter,
        )

        self._init_service_discovery()
        storage = RecognitionStorage(
            RecognitionStorageWriter(self.__args.voice_log_dir, self._create_s3_client)
        )
        try:
            speech_recognizer = self._build_execution(storage)
        except BaseException:
            storage.close()
            raise
        try:
            # 重みの取得・照合・復元が完了してから利用側へ登録する。
            self.sd_reporter.start()
            uvicorn.run(
                self.create_app(speech_recognizer),
                host=self.__args.host,
                port=self.__args.port,
                log_config=None,
                ws_max_size=MAX_REQUEST_BYTES,
            )
        except KeyboardInterrupt:
            pass
        finally:
            try:
                speech_recognizer.close()
            finally:
                storage.close()

    def create_app(self, speech_recognizer: RecognizerExecution) -> FastAPI:
        """NeMo の登録名を共通の接続管理へ渡す。"""
        return create_recognizer_app(speech_recognizer, "SpeechRecognizer")


def main() -> None:
    """コマンドから起動するときだけプロセス名・引数・ログを設定する。"""
    setproctitle("SPRecognizer")
    args: SpeechRecognizerNemoProcessArgument = (
        SpeechRecognizerNemoProcessArgument.argparse()
    )
    logging.config.dictConfig(
        SincromisorLoggerConfig.generate(
            log_file=args.log_file, stdout=True, probe_service="SpeechRecognizer"
        ),
    )
    SpeechRecognizerNemoProcess(args=args).start()


if __name__ == "__main__":
    main()
