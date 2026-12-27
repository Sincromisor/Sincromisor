# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""TextProcessorの起動引数と環境変数境界を定義する。"""

from argparse import ArgumentParser

from pydantic import field_validator
from sincro_config import SincromisorArgumentParser

from ..chat_backend import (
    DEFAULT_CHAT_BACKEND,
    DEFAULT_FAMILY_AGENT_ID,
    DEFAULT_MASTRA_AGENT_ID,
    SUPPORTED_CHAT_BACKENDS,
    ChatBackendKind,
)


class TextProcessorProcessArgument(SincromisorArgumentParser):
    """TextProcessorの待受設定と、chatモードで使うバックエンド接続設定を保持する。"""

    host: str
    port: int
    public_bind_host: str
    public_bind_port: int
    chat_backend: ChatBackendKind = DEFAULT_CHAT_BACKEND
    mastra_url: str
    mastra_token: str | None
    mastra_agent_id: str = DEFAULT_MASTRA_AGENT_ID
    family_agent_id: str = DEFAULT_FAMILY_AGENT_ID

    @field_validator("chat_backend", mode="before")
    @classmethod
    def _validate_chat_backend(cls, value: object) -> str:
        """未知または空のチャットバックエンド指定を起動時の引数検証で拒否する。"""
        if not isinstance(value, str):
            raise TypeError("Chat backend must be a string.")
        normalized = value.strip()
        if normalized not in SUPPORTED_CHAT_BACKENDS:
            allowed = ", ".join(SUPPORTED_CHAT_BACKENDS)
            raise ValueError(
                f"Unsupported chat backend: {value!r}. Expected one of: {allowed}.",
            )
        return normalized

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        super().set_args(parser=parser)

        default_bind_port: int = 8004

        cls.add_argument(
            parser=parser,
            cmd_name="--host",
            env_name="SINCRO_PROCESSOR_HOST",
            default="127.0.0.1",
            help="Host to bind to(default: 127.0.0.1)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--port",
            env_name="SINCRO_PROCESSOR_PORT",
            default=default_bind_port,
            help=f"Port to bind to(default: {default_bind_port})",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-host",
            env_name="SINCRO_PROCESSOR_PUBLIC_BIND_HOST",
            default=None,
            help="Public bind address",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-port",
            env_name="SINCRO_PROCESSOR_PUBLIC_BIND_PORT",
            default=default_bind_port,
            help=f"Public bind port(default: {default_bind_port})",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--chat-backend",
            env_name="SINCRO_CHAT_BACKEND",
            default=DEFAULT_CHAT_BACKEND,
            help=(
                "chatモードで使用するバックエンド"
                f"（{' / '.join(SUPPORTED_CHAT_BACKENDS)}、既定: {DEFAULT_CHAT_BACKEND}）"
            ),
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--mastra-url",
            env_name="SINCRO_PROCESSOR_MASTRA_URL",
            default="http://agent-server:4111",
            help="MastraのURL（既定: http://agent-server:4111）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--mastra-token",
            env_name="SINCRO_PROCESSOR_MASTRA_TOKEN",
            default=None,
            help="Mastraのアクセストークン（既定: なし）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--mastra-agent-id",
            env_name="SINCRO_PROCESSOR_MASTRA_AGENT_ID",
            default=DEFAULT_MASTRA_AGENT_ID,
            help=f"specialist用MastraエージェントID（既定: {DEFAULT_MASTRA_AGENT_ID}）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--family-agent-id",
            env_name="SINCRO_PROCESSOR_FAMILY_AGENT_ID",
            default=DEFAULT_FAMILY_AGENT_ID,
            help=f"family用MastraエージェントID（既定: {DEFAULT_FAMILY_AGENT_ID}）",
        )
