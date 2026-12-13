"""日本語解析サービスの待受先とVOICEVOX接続先を引数・環境変数から検証する。"""

from argparse import ArgumentParser

from pydantic import Field, field_validator
from sincro_config import SincromisorArgumentParser

# 既存の内部サービスポート（8001〜8007）と重複しない単体起動用ポート。
DEFAULT_ANALYZER_PORT = 8008
# VOICEVOX標準APIの既定ポート。
DEFAULT_VOICEVOX_PORT = 50021
# VoiceVox.pyの接続・読取り上限と揃えた待機時間（秒）。
DEFAULT_CONNECT_TIMEOUT_SECONDS = 5.0
DEFAULT_READ_TIMEOUT_SECONDS = 30.0


class JapaneseAnalyzerProcessArgument(SincromisorArgumentParser):
    """単体起動時の待受先、VOICEVOX接続先、HTTP待機上限を保持する設定モデル。

    環境変数の読取りは本クラスに集約し、サービス本体では検証済みの属性だけを使う。
    Consul設定は基底クラスから継承するが、単体起動では未設定を許容する。
    """

    host: str
    port: int = Field(gt=0, le=65535)
    voicevox_host: str
    voicevox_port: int = Field(gt=0, le=65535)
    voicevox_connect_timeout: float = Field(gt=0, allow_inf_nan=False)
    voicevox_read_timeout: float = Field(gt=0, allow_inf_nan=False)

    @field_validator("host", "voicevox_host")
    @classmethod
    def _reject_blank_host(cls, value: str) -> str:
        """空文字や空白だけのホスト指定を起動時に拒否する。"""
        stripped = value.strip()
        if not stripped:
            raise ValueError("Host must not be blank.")
        return stripped

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """CLI引数と環境変数の対応を登録する。"""
        super().set_args(parser=parser)

        cls.add_argument(
            parser=parser,
            cmd_name="--host",
            env_name="SINCRO_ANALYZER_HOST",
            default="127.0.0.1",
            help="Host to bind to (default: 127.0.0.1)",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--port",
            env_name="SINCRO_ANALYZER_PORT",
            default=DEFAULT_ANALYZER_PORT,
            help=f"Port to bind to (default: {DEFAULT_ANALYZER_PORT})",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--voicevox-host",
            env_name="SINCRO_ANALYZER_VOICEVOX_HOST",
            default="127.0.0.1",
            help="VOICEVOX host (default: 127.0.0.1)",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--voicevox-port",
            env_name="SINCRO_ANALYZER_VOICEVOX_PORT",
            default=DEFAULT_VOICEVOX_PORT,
            help=f"VOICEVOX port (default: {DEFAULT_VOICEVOX_PORT})",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--voicevox-connect-timeout",
            env_name="SINCRO_ANALYZER_VOICEVOX_CONNECT_TIMEOUT",
            default=DEFAULT_CONNECT_TIMEOUT_SECONDS,
            help=(
                "VOICEVOX HTTP connect timeout in seconds "
                f"(default: {DEFAULT_CONNECT_TIMEOUT_SECONDS})"
            ),
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--voicevox-read-timeout",
            env_name="SINCRO_ANALYZER_VOICEVOX_READ_TIMEOUT",
            default=DEFAULT_READ_TIMEOUT_SECONDS,
            help=(
                "VOICEVOX HTTP read timeout in seconds "
                f"(default: {DEFAULT_READ_TIMEOUT_SECONDS})"
            ),
        )
