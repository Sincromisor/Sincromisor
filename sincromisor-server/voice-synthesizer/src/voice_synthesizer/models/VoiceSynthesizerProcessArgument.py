# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""音声合成プロセスの環境変数とCLI引数を検証する。"""

from argparse import ArgumentParser
from typing import Literal, Self

from pydantic import ConfigDict, Field, model_validator
from sincro_config import SincromisorArgumentParser
from voice_synthesizer.analyzer_client import (
    DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS,
    DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS,
    DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS,
    AnalyzerClientConfig,
)
from voice_synthesizer.cache_policy import PolicyName


class VoiceSynthesizerProcessArgument(SincromisorArgumentParser):
    """解析先の選択と日本語解析クライアントの待機・復帰条件を保持する。

    モデルや辞書の設定は日本語解析サービス側に委ね、ここでは接続先切替と
    障害時フォールバックの時間制御だけを管理する。
    """

    query_source: Literal["direct", "japanese_analyzer"] = "japanese_analyzer"
    analyzer_connect_timeout: float = Field(
        default=DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS,
        gt=0,
        allow_inf_nan=False,
    )
    analyzer_read_timeout: float = Field(
        default=DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS,
        gt=0,
        allow_inf_nan=False,
    )
    analyzer_recovery_cooldown: float = Field(
        default=DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS,
        gt=0,
        allow_inf_nan=False,
    )
    host: str
    port: int
    public_bind_host: str
    public_bind_port: int
    voicevox_default_style_id: int
    model_config = ConfigDict(hide_input_in_errors=True)
    cache_policy: PolicyName = "all"
    cache_max_chars: int = Field(default=16, gt=0)
    s3_access_key: str = ""
    s3_secret_key: str = ""

    @model_validator(mode="after")
    def check_cache_credentials(self) -> Self:
        """キャッシュ無効時は認証情報なしで起動する。"""
        if self.cache_policy != "off" and not (
            self.s3_access_key and self.s3_secret_key
        ):
            raise ValueError("Voice cache requires S3 credentials")
        return self

    def analyzer_client_config(self) -> AnalyzerClientConfig:
        """検証済みの解析待機上限と再探索間隔をクライアント設定へまとめる。"""
        return AnalyzerClientConfig(
            connect_timeout=self.analyzer_connect_timeout,
            read_timeout=self.analyzer_read_timeout,
            recovery_cooldown=self.analyzer_recovery_cooldown,
        )

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """既定では独立した日本語解析サービスを参照し、必要に応じて直接接続へ戻せるようにする。"""
        super().set_args(parser=parser)
        cls.add_argument(
            parser,
            "--cache-policy",
            "SINCRO_SYNTHESIZER_CACHE_POLICY",
            "合成音声の保存対象",
            "all",
        )
        cls.add_argument(
            parser,
            "--cache-max-chars",
            "SINCRO_SYNTHESIZER_CACHE_MAX_CHARS",
            "短文として扱う文字数の上限",
            16,
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--query-source",
            env_name="SINCRO_SYNTHESIZER_QUERY_SOURCE",
            default="japanese_analyzer",
            help="Query source: japanese_analyzer or direct (default: japanese_analyzer)",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--analyzer-connect-timeout",
            env_name="SINCRO_SYNTHESIZER_ANALYZER_CONNECT_TIMEOUT",
            default=DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS,
            help=(
                "JapaneseAnalyzer HTTP connect timeout in seconds "
                f"(default: {DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS})"
            ),
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--analyzer-read-timeout",
            env_name="SINCRO_SYNTHESIZER_ANALYZER_READ_TIMEOUT",
            default=DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS,
            help=(
                "JapaneseAnalyzer HTTP read timeout in seconds "
                f"(default: {DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS})"
            ),
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--analyzer-recovery-cooldown",
            env_name="SINCRO_SYNTHESIZER_ANALYZER_RECOVERY_COOLDOWN",
            default=DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS,
            help=(
                "Cooldown seconds before retrying JapaneseAnalyzer on a new utterance "
                f"(default: {DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS})"
            ),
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
            default="",
            help="S3 access key(default: None)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--s3-secret-key",
            env_name="SINCRO_S3_SECRET_KEY",
            default="",
            help="S3 secret key(default: None)",
        )
