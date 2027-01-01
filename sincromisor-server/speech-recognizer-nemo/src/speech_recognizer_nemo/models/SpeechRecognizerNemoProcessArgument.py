# ruff: noqa: N999  # reason: 既存の設定モデルのモジュール名とインポート経路を維持するため。
"""GPU認識サービスのコマンド引数と環境変数を起動設定に変換する。"""

from argparse import ArgumentParser
from typing import Literal

from pydantic import Field, field_validator
from sincro_config import SincromisorArgumentParser
from speech_recognizer_cpu.tinyasr_model import (
    DEFAULT_BEAM_SIZE,
    DEFAULT_MODEL_DIRECTORY,
    DEFAULT_THREADS,
    TinyASRPositiveInt,
)

# GPU認識サービス全体で共有する推論精度・暫定処理モードの正本型。
type RecognizerPrecision = Literal["bf16", "fp32", "int8"]
type RecognizerPartialMode = Literal["throttled", "cpu", "gpu"]


class SpeechRecognizerNemoProcessArgument(SincromisorArgumentParser):
    """GPU認識サービス（Parakeet）の推論精度、暫定処理モード、確定時の辞書設定を保持する。"""

    precision: RecognizerPrecision = "bf16"
    partial_mode: RecognizerPartialMode = "throttled"
    partial_min_interval_ms: int = Field(default=600, gt=0)
    idle_offload_seconds: int = Field(default=300, ge=0)
    cpu_model_dir: str = str(DEFAULT_MODEL_DIRECTORY)
    cpu_threads: TinyASRPositiveInt = DEFAULT_THREADS
    cpu_beam_size: TinyASRPositiveInt = DEFAULT_BEAM_SIZE
    host: str

    @field_validator("partial_min_interval_ms", mode="before")
    @classmethod
    def _validate_partial_min_interval_ms(cls, value: object) -> int:
        """暫定推論の最小間隔に真偽値や小数が暗黙変換されるのを防ぎ、正の整数だけを許す。"""
        if isinstance(value, int) and not isinstance(value, bool):
            return value
        if isinstance(value, str) and value.isdigit():
            return int(value)
        raise ValueError("partial_min_interval_ms must be a positive integer")

    @field_validator("idle_offload_seconds", mode="before")
    @classmethod
    def _validate_idle_offload_seconds(cls, value: object) -> int:
        """アイドル退避秒数に真偽値・小数・負数が混ざるのを防ぎ、非負整数だけを許す。"""
        if isinstance(value, int) and not isinstance(value, bool):
            return value
        if isinstance(value, str) and value.isdigit():
            return int(value)
        raise ValueError("idle_offload_seconds must be a non-negative integer")

    port: int
    public_bind_host: str
    public_bind_port: int
    s3_access_key: str | None
    s3_secret_key: str | None
    voice_log_dir: str | None
    proper_noun_enable: bool
    proper_noun_dict_path: str | None
    proper_noun_context_biasing_enable: bool
    proper_noun_context_biasing_beam_size: int
    proper_noun_nbest_enable: bool
    proper_noun_nbest_beam_size: int

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """共通引数にGPU認識サービスの設定を加える。"""
        super().set_args(parser=parser)
        cls.add_argument(
            parser=parser,
            cmd_name="--precision",
            env_name="SINCRO_RECOGNIZER_PRECISION",
            default="bf16",
            help="GPU推論精度（bf16 / fp32 / int8）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--partial-mode",
            env_name="SINCRO_RECOGNIZER_PARTIAL_MODE",
            default="throttled",
            help="暫定認識モード（throttled / cpu / gpu）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--partial-min-interval-ms",
            env_name="SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS",
            default=600,
            help="throttled時のGPU暫定推論の最小間隔（ms、正の整数、既定: 600）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--idle-offload-seconds",
            env_name="SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS",
            default=300,
            help="無通信時にGPUモデルをCPUへ退避するまでの秒数（0で無効、非負整数、既定: 300）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--cpu-model-dir",
            env_name="SINCRO_CPU_RECOGNIZER_MODEL_DIR",
            default=str(DEFAULT_MODEL_DIRECTORY),
            help="cpu暫定モードで使うTinyASR資材ディレクトリ",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--cpu-threads",
            env_name="SINCRO_CPU_RECOGNIZER_THREADS",
            default=DEFAULT_THREADS,
            help="TinyASRの推論スレッド数",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--cpu-beam-size",
            env_name="SINCRO_CPU_RECOGNIZER_BEAM_SIZE",
            default=DEFAULT_BEAM_SIZE,
            help="TinyASRの探索幅（1は貪欲復号）",
        )

        default_bind_port: int = 8003

        cls.add_argument(
            parser=parser,
            cmd_name="--host",
            env_name="SINCRO_RECOGNIZER_HOST",
            default="127.0.0.1",
            help="Host to bind to(default: 127.0.0.1)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--port",
            env_name="SINCRO_RECOGNIZER_PORT",
            default=default_bind_port,
            help=f"Port to bind to(default: {default_bind_port})",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-host",
            env_name="SINCRO_RECOGNIZER_PUBLIC_BIND_HOST",
            default=None,
            help="Public bind address",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-port",
            env_name="SINCRO_RECOGNIZER_PUBLIC_BIND_PORT",
            default=default_bind_port,
            help=f"Public bind port(default: {default_bind_port})",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--s3-access-key",
            env_name="SINCRO_S3_ACCESS_KEY",
            default=None,
            help="S3 access key(default: None)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--s3-secret-key",
            env_name="SINCRO_S3_SECRET_KEY",
            default=None,
            help="S3 secret key(default: None)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--voice-log-dir",
            env_name="SINCRO_RECOGNIZER_VOICE_LOG_DIR",
            default=None,
            help="voice log directory path",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--proper-noun-enable",
            env_name="SINCRO_RECOGNIZER_PROPER_NOUN_ENABLE",
            default=False,
            help="Enable proper noun dictionary loading(default: false)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--proper-noun-dict-path",
            env_name="SINCRO_RECOGNIZER_PROPER_NOUN_DICT_PATH",
            default=None,
            help="Proper noun dictionary CSV path(default: None)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--proper-noun-context-biasing-enable",
            env_name="SINCRO_RECOGNIZER_PROPER_NOUN_CONTEXT_BIASING_ENABLE",
            default=False,
            help="Enable confirmed-only proper noun context biasing(default: false)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--proper-noun-context-biasing-beam-size",
            env_name="SINCRO_RECOGNIZER_PROPER_NOUN_CONTEXT_BIASING_BEAM_SIZE",
            default=4,
            help="Beam size for confirmed-only context biasing(default: 4)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--proper-noun-nbest-enable",
            env_name="SINCRO_RECOGNIZER_PROPER_NOUN_NBEST_ENABLE",
            default=False,
            help="Enable confirmed-only N-best reranking for ambiguous proper nouns(default: false)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--proper-noun-nbest-beam-size",
            env_name="SINCRO_RECOGNIZER_PROPER_NOUN_NBEST_BEAM_SIZE",
            default=4,
            help="Beam size for confirmed-only N-best reranking(default: 4)",
        )
