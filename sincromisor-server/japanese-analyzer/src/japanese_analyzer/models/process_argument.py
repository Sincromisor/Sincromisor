"""日本語解析サービスの待受先、解析方式、VOICEVOX/Mecari設定を引数・環境変数から検証する。"""

from argparse import ArgumentParser
from typing import Literal, Self

from pydantic import Field, field_validator, model_validator
from sincro_config import SincromisorArgumentParser

# 既存の内部サービスポート（8001〜8007）と重複しないポート。
DEFAULT_ANALYZER_PORT = 8008
# VOICEVOX標準APIの既定ポート。
DEFAULT_VOICEVOX_PORT = 50021
# VoiceVox.pyの接続・読取り上限と揃えた待機時間（秒）。
DEFAULT_CONNECT_TIMEOUT_SECONDS = 5.0
DEFAULT_READ_TIMEOUT_SECONDS = 30.0
# Mecari常駐ワーカーの起動・1要求あたり待機上限（秒）。
DEFAULT_MECARI_STARTUP_TIMEOUT_SECONDS = 30.0
DEFAULT_MECARI_REQUEST_TIMEOUT_SECONDS = 10.0

type AnalyzerModeName = Literal["voicevox", "mecari"]


class JapaneseAnalyzerProcessArgument(SincromisorArgumentParser):
    """起動時の待受先、解析方式、VOICEVOX接続先、Mecari・辞書設定を保持する設定モデル。

    環境変数の読取りは本クラスに集約し、サービス本体では検証済みの属性だけを使う。
    Consul設定は基底クラスから継承するが、単体起動では未設定を許容する。
    """

    host: str
    port: int = Field(gt=0, le=65535)
    public_bind_host: str | None = None
    public_bind_port: int | None = Field(default=None, gt=0, le=65535)
    analyzer_mode: AnalyzerModeName
    voicevox_host: str
    voicevox_port: int = Field(gt=0, le=65535)
    voicevox_connect_timeout: float = Field(gt=0, allow_inf_nan=False)
    voicevox_read_timeout: float = Field(gt=0, allow_inf_nan=False)
    mecari_worker: str | None = None
    mecari_model: str | None = None
    mecari_startup_timeout: float = Field(gt=0, allow_inf_nan=False)
    mecari_request_timeout: float = Field(gt=0, allow_inf_nan=False)
    proper_noun_dictionary: str | None = None
    normalization_rules: bool = True

    @field_validator("host", "voicevox_host")
    @classmethod
    def _reject_blank_host(cls, value: str) -> str:
        """空文字や空白だけのホスト指定を起動時に拒否する。"""
        stripped = value.strip()
        if not stripped:
            raise ValueError("Host must not be blank.")
        return stripped

    @field_validator("analyzer_mode", mode="before")
    @classmethod
    def _normalize_analyzer_mode(cls, value: object) -> object:
        """解析方式の前後空白と大文字小文字を吸収する。"""
        if isinstance(value, str):
            return value.strip().lower()
        return value

    @field_validator(
        "mecari_worker", "mecari_model", "proper_noun_dictionary", mode="before"
    )
    @classmethod
    def _empty_path_to_none(cls, value: object) -> object:
        """空文字や空白だけの任意パス指定を未設定(None)として扱う。"""
        if isinstance(value, str):
            stripped = value.strip()
            return stripped or None
        return value

    @field_validator("normalization_rules", mode="before")
    @classmethod
    def _parse_bool_flag(cls, value: object) -> object:
        """環境変数・CLIからの真偽値文字列を厳密に解釈する。"""
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            normalized = value.strip().lower()
            if normalized in {"true", "1", "yes", "on"}:
                return True
            if normalized in {"false", "0", "no", "off"}:
                return False
        raise ValueError("normalization_rules must be a boolean string (true/false).")

    @model_validator(mode="after")
    def _validate_mode_requirements(self) -> Self:
        """Consul登録とMecari解析でそれぞれ必要になる設定を検証する。"""
        if self.consul_agent_host is not None:
            if (
                not self.consul_agent_host.strip()
                or not (self.public_bind_host or "").strip()
            ):
                raise ValueError(
                    "Consul registration requires agent and public bind hosts."
                )
            if (
                self.consul_agent_port is None
                or not 1 <= self.consul_agent_port <= 65535
            ):
                raise ValueError("Invalid Consul agent port.")
        if self.analyzer_mode == "mecari":
            if self.mecari_worker is None:
                raise ValueError(
                    "mecari_worker is required when analyzer_mode is 'mecari'."
                )
            if self.mecari_model is None:
                raise ValueError(
                    "mecari_model is required when analyzer_mode is 'mecari'."
                )
        return self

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
            cmd_name="--public-bind-host",
            env_name="SINCRO_ANALYZER_PUBLIC_BIND_HOST",
            help="Consulに登録するホスト名",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-port",
            env_name="SINCRO_ANALYZER_PUBLIC_BIND_PORT",
            help="Consulに登録するポート（省略時は待受ポート）",
        )
        cls._set_analyzer_args(parser)

    @classmethod
    def _set_analyzer_args(cls, parser: ArgumentParser) -> None:
        """解析方式と接続先の設定を登録する。"""
        cls.add_argument(
            parser=parser,
            cmd_name="--analyzer-mode",
            env_name="SINCRO_ANALYZER_MODE",
            default="voicevox",
            help="Analyzer backend mode: voicevox or mecari (default: voicevox)",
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
        cls._set_mecari_args(parser)

    @classmethod
    def _set_mecari_args(cls, parser: ArgumentParser) -> None:
        """Mecariワーカーと読みの調整設定を登録する。"""
        cls.add_argument(
            parser=parser,
            cmd_name="--mecari-worker",
            env_name="SINCRO_ANALYZER_MECARI_WORKER",
            default=None,
            help="Path to mecari_worker binary (required for --analyzer-mode mecari)",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--mecari-model",
            env_name="SINCRO_ANALYZER_MECARI_MODEL",
            default=None,
            help="Path to mecari_prons_pitch.bin (required for --analyzer-mode mecari)",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--mecari-startup-timeout",
            env_name="SINCRO_ANALYZER_MECARI_STARTUP_TIMEOUT",
            default=DEFAULT_MECARI_STARTUP_TIMEOUT_SECONDS,
            help=(
                "Mecari worker startup timeout in seconds "
                f"(default: {DEFAULT_MECARI_STARTUP_TIMEOUT_SECONDS})"
            ),
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--mecari-request-timeout",
            env_name="SINCRO_ANALYZER_MECARI_REQUEST_TIMEOUT",
            default=DEFAULT_MECARI_REQUEST_TIMEOUT_SECONDS,
            help=(
                "Mecari worker request timeout in seconds "
                f"(default: {DEFAULT_MECARI_REQUEST_TIMEOUT_SECONDS})"
            ),
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--proper-noun-dictionary",
            env_name="SINCRO_ANALYZER_PROPER_NOUN_DICTIONARY",
            default=None,
            help="Optional path to proper noun CSV dictionary for reading overrides",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--normalization-rules",
            env_name="SINCRO_ANALYZER_NORMALIZATION_RULES",
            default="true",
            help=(
                "Enable numeric/symbol reading normalization rules in mecari mode "
                "(true/false, default: true)"
            ),
        )
