"""CPUサービスの起動設定を既存の引数・環境変数境界で検証する。"""

from argparse import ArgumentParser
from pathlib import Path
from typing import ClassVar

from pydantic import Field
from sincro_config import SincromisorArgumentParser

from .tinyasr_model import (
    DEFAULT_BEAM_SIZE,
    DEFAULT_MODEL_DIRECTORY,
    DEFAULT_THREADS,
    TinyASRPositiveInt,
)


class CPUSettings(SincromisorArgumentParser):
    """共有の保存・辞書設定と、CPUモデルの固定資材の場所を保持する。"""

    public_bind_default: ClassVar[str] = "speech-recognizer-cpu"

    host: str
    port: int = Field(gt=0, le=65535)
    public_bind_host: str
    public_bind_port: int = Field(gt=0, le=65535)
    model_directory: Path
    threads: TinyASRPositiveInt
    beam_size: TinyASRPositiveInt
    s3_access_key: str | None
    s3_secret_key: str | None
    voice_log_dir: str | None
    proper_noun_enable: bool
    proper_noun_dict_path: str | None

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """環境変数はここだけで読み、認識・保存処理へ型付きで渡す。"""
        super().set_args(parser)
        fields = [
            ("host", "SINCRO_RECOGNIZER_HOST", "127.0.0.1"),
            ("port", "SINCRO_RECOGNIZER_PORT", 8003),
            (
                "public-bind-host",
                "SINCRO_RECOGNIZER_PUBLIC_BIND_HOST",
                cls.public_bind_default,
            ),
            ("public-bind-port", "SINCRO_RECOGNIZER_PUBLIC_BIND_PORT", 8003),
            (
                "model-directory",
                "SINCRO_CPU_RECOGNIZER_MODEL_DIR",
                str(DEFAULT_MODEL_DIRECTORY),
            ),
            ("threads", "SINCRO_CPU_RECOGNIZER_THREADS", DEFAULT_THREADS),
            ("beam-size", "SINCRO_CPU_RECOGNIZER_BEAM_SIZE", DEFAULT_BEAM_SIZE),
            ("s3-access-key", "SINCRO_S3_ACCESS_KEY", None),
            ("s3-secret-key", "SINCRO_S3_SECRET_KEY", None),
            ("voice-log-dir", "SINCRO_RECOGNIZER_VOICE_LOG_DIR", None),
            ("proper-noun-enable", "SINCRO_RECOGNIZER_PROPER_NOUN_ENABLE", "false"),
            ("proper-noun-dict-path", "SINCRO_RECOGNIZER_PROPER_NOUN_DICT_PATH", None),
        ]
        for name, environment, default in fields:
            cls.add_argument(
                parser=parser,
                cmd_name=f"--{name}",
                env_name=environment,
                default=default,
                help=f"認識サービスの{name}",
            )
