# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""TextProcessorの起動引数と環境変数境界を定義する。"""

from argparse import ArgumentParser
from typing import Literal

from pydantic import PositiveInt, field_validator
from sincro_config import SincromisorArgumentParser

from ..chat_backend import (
    DEFAULT_CHAT_BACKEND,
    DEFAULT_FAMILY_AGENT_ID,
    DEFAULT_MASTRA_AGENT_ID,
    DEFAULT_WORKER_MODEL,
    DEFAULT_WORKER_STREAM_TOOL_PROGRESS,
    SUPPORTED_CHAT_BACKENDS,
    ChatBackendKind,
)


class TextProcessorProcessArgument(SincromisorArgumentParser):
    """TextProcessorの待受設定と、chatモードで使うバックエンド接続設定を保持する。"""

    segmentation: Literal["punctuation", "sudachi"] = "sudachi"
    segment_max_chars: PositiveInt = 48
    host: str
    port: int
    public_bind_host: str
    public_bind_port: int
    chat_backend: ChatBackendKind = DEFAULT_CHAT_BACKEND
    mastra_url: str
    mastra_token: str | None
    mastra_agent_id: str = DEFAULT_MASTRA_AGENT_ID
    family_agent_id: str = DEFAULT_FAMILY_AGENT_ID
    worker_url: str = ""
    worker_model: str = DEFAULT_WORKER_MODEL
    worker_api_key: str = ""
    worker_stream_tool_progress: bool = DEFAULT_WORKER_STREAM_TOOL_PROGRESS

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

    @field_validator("worker_stream_tool_progress", mode="before")
    @classmethod
    def _validate_worker_stream_tool_progress(cls, value: object) -> bool:
        """環境変数・CLIからの真偽値指定を厳密に解釈し、誤表記の黙認を防ぐ。"""
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            normalized = value.strip().lower()
            if normalized in {"true", "1", "yes", "on"}:
                return True
            if normalized in {"false", "0", "no", "off"}:
                return False
        raise ValueError(
            "worker_stream_tool_progress must be a boolean string (true/false).",
        )

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        super().set_args(parser=parser)

        cls.add_argument(
            parser,
            "--segmentation",
            "SINCRO_PROCESSOR_SEGMENTATION",
            "シンクロの分割方式",
            "sudachi",
        )
        cls.add_argument(
            parser,
            "--segment-max-chars",
            "SINCRO_PROCESSOR_SEGMENT_MAX_CHARS",
            "句読点分割の上限文字数",
            48,
        )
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

        cls.add_argument(
            parser=parser,
            cmd_name="--worker-url",
            env_name="SINCRO_PROCESSOR_WORKER_URL",
            default="",
            help="worker用OpenAI互換APIのベースURL（worker選択時は必須）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--worker-model",
            env_name="SINCRO_PROCESSOR_WORKER_MODEL",
            default=DEFAULT_WORKER_MODEL,
            help=f"worker用OpenAI互換モデル識別子（既定: {DEFAULT_WORKER_MODEL}）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--worker-api-key",
            env_name="SINCRO_PROCESSOR_WORKER_API_KEY",
            default="",
            help="worker用Bearer認証キー（任意、既定: なし）",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--worker-stream-tool-progress",
            env_name="SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESS",
            default=DEFAULT_WORKER_STREAM_TOOL_PROGRESS,
            help="workerのツール実行進捗を本文ストリームへ含めるか（既定: false）",
        )
