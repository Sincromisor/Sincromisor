"""音声合成プロセスの環境変数とCLI引数を検証する。"""

from argparse import ArgumentParser
from typing import Literal

from sincro_config import SincromisorArgumentParser


class VoiceSynthesizerProcessArgument(SincromisorArgumentParser):
    """解析先だけを選択し、モデルや辞書の設定は解析サービスに任せる。"""

    query_source: Literal["direct", "japanese_analyzer"] = "direct"
    host: str
    port: int
    public_bind_host: str
    public_bind_port: int
    voicevox_default_style_id: int
    s3_access_key: str
    s3_secret_key: str

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """既存環境では解析サービスを探索せず、直接接続を保つ。"""
        super().set_args(parser=parser)
        cls.add_argument(
            parser=parser,
            cmd_name="--query-source",
            env_name="SINCRO_SYNTHESIZER_QUERY_SOURCE",
            default="direct",
            help="Query source (direct or japanese_analyzer)",
        )

        default_bind_port: int = 8005

        cls.add_argument(
            parser=parser,
            cmd_name="--host",
            env_name="SINCRO_SYNTHESIZER_HOST",
            default="127.0.0.1",
            help="Host to bind to(default: 127.0.0.1)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--port",
            env_name="SINCRO_SYNTHESIZER_PORT",
            default=default_bind_port,
            help=f"Port to bind to(default: {default_bind_port})",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-host",
            env_name="SINCRO_SYNTHESIZER_PUBLIC_BIND_HOST",
            default=None,
            help="Public bind address",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-port",
            env_name="SINCRO_SYNTHESIZER_PUBLIC_BIND_PORT",
            default=default_bind_port,
            help=f"Public bind port(default: {default_bind_port})",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--voicevox-default-style-id",
            env_name="SINCRO_SYNTHESIZER_VOICEVOX_DEFAULT_STYLE_ID",
            default=0,
            help="VOICEVOX Style ID(default: 0)",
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
