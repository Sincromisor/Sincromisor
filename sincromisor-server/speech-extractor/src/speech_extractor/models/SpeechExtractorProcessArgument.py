# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
from argparse import ArgumentParser
from typing import Self

from pydantic import model_validator
from sincro_config import SincromisorArgumentParser

from ..vad_onset import DEFAULT_VAD_ONSET, VadOnsetConfig


class SpeechExtractorProcessArgument(SincromisorArgumentParser):
    """起動時の接続設定と、全接続に適用するVAD開始条件を所有する。"""

    host: str
    port: int
    public_bind_host: str
    public_bind_port: int
    vad_start_threshold: float = DEFAULT_VAD_ONSET.start_threshold
    vad_min_speech_ms: int = DEFAULT_VAD_ONSET.min_speech_ms

    @property
    def vad_onset(self) -> VadOnsetConfig:
        """状態処理に渡す開始条件を構築する。"""
        return VadOnsetConfig(self.vad_start_threshold, self.vad_min_speech_ms)

    @model_validator(mode="after")
    def validate_vad_onset(self) -> Self:
        """起動時の型検証にVAD開始条件の範囲検査を含める。"""
        _ = self.vad_onset
        return self

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """接続設定とVADの開始条件をCLI・環境変数から同じ優先順で読み取る。"""
        super().set_args(parser=parser)

        default_bind_port: int = 8002

        cls.add_argument(
            parser=parser,
            cmd_name="--host",
            env_name="SINCRO_EXTRACTOR_HOST",
            default="127.0.0.1",
            help="Host to bind to(default: 127.0.0.1)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--port",
            env_name="SINCRO_EXTRACTOR_PORT",
            default=default_bind_port,
            help=f"Port to bind to(default: {default_bind_port})",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-host",
            env_name="SINCRO_EXTRACTOR_PUBLIC_BIND_HOST",
            default=None,
            help="Public bind address",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--public-bind-port",
            env_name="SINCRO_EXTRACTOR_PUBLIC_BIND_PORT",
            default=default_bind_port,
            help=f"Public bind port(default: {default_bind_port})",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--vad-start-threshold",
            env_name="SINCRO_EXTRACTOR_VAD_START_THRESHOLD",
            default=DEFAULT_VAD_ONSET.start_threshold,
            help="VAD speech onset probability (0.35..1.0)",
        )

        cls.add_argument(
            parser=parser,
            cmd_name="--vad-min-speech-ms",
            env_name="SINCRO_EXTRACTOR_VAD_MIN_SPEECH_MS",
            default=DEFAULT_VAD_ONSET.min_speech_ms,
            help="Minimum consecutive speech duration (32..500 ms)",
        )
