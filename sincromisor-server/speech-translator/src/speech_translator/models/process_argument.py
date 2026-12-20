"""音声翻訳プロセスのCLI引数と環境変数を検証する。"""

from argparse import ArgumentParser
from typing import Literal, Self

from pydantic import Field, field_validator, model_validator
from sincro_config import SincromisorArgumentParser

type EngineName = Literal["livoice", "fake"]
type QuantizationMode = Literal["bf16", "thinker-int8", "thinker-int4", "int4"]


class SpeechTranslatorProcessArgument(SincromisorArgumentParser):
    """待受先とエンジン設定を保持し、Consul未指定での単体起動を許す。"""

    host: str = "127.0.0.1"
    port: int = Field(default=8009, gt=0, le=65535)
    public_bind_host: str | None = None
    public_bind_port: int | None = Field(default=None, gt=0, le=65535)
    consul_agent_host: str | None = None
    consul_agent_port: int | None = Field(default=8500, gt=0, le=65535)
    log_file: str | None = None
    engine: EngineName = "livoice"
    model_dir: str | None = None
    quantization: QuantizationMode = "bf16"
    busy_timeout: float = Field(default=3.0, gt=0, allow_inf_nan=False)
    idle_offload_seconds: int = Field(default=300, ge=0)

    @field_validator("idle_offload_seconds", mode="before")
    @classmethod
    def _validate_idle_offload_seconds(cls, value: object) -> int:
        """アイドル退避秒数に真偽値・小数・負数が混ざるのを防ぎ、非負整数だけを許す。"""
        if isinstance(value, int) and not isinstance(value, bool):
            return value
        if isinstance(value, str) and value.isdigit():
            return int(value)
        raise ValueError("idle_offload_seconds must be a non-negative integer")

    @model_validator(mode="after")
    def validate_hosts(self) -> Self:
        """Consulを利用する場合は登録先ホストも必須とする。"""
        if not self.host.strip():
            raise ValueError("Invalid bind host")
        if self.consul_agent_host is not None and (
            self.consul_agent_port is None
            or not self.consul_agent_host.strip()
            or not (self.public_bind_host or "").strip()
        ):
            raise ValueError("Consul registration requires agent and public bind hosts")
        return self

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """共通設定と翻訳固有の起動設定を登録する。"""
        super().set_args(parser)
        for name, default, help_text in (
            ("host", "127.0.0.1", "Bind host"),
            ("port", 8009, "Bind port"),
            ("public-bind-host", None, "Consul registration host"),
            ("public-bind-port", None, "Consul registration port"),
            ("engine", "livoice", "Translation engine"),
            ("model-dir", None, "Model directory"),
            ("quantization", "bf16", "CUDA weight-only quantization mode"),
            ("busy-timeout", 3.0, "Session acquisition timeout in seconds"),
            (
                "idle-offload-seconds",
                300,
                "Idle seconds before offloading GPU model to CPU (0 disables)",
            ),
        ):
            cls.add_argument(
                parser,
                f"--{name}",
                f"SINCRO_TRANSLATOR_{name.upper().replace('-', '_')}",
                help_text,
                default,
            )
