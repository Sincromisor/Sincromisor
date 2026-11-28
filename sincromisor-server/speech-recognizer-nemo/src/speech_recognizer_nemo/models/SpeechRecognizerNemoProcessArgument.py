from argparse import ArgumentParser
from typing import Literal, Self

from pydantic import model_validator
from sincro_config import SincromisorArgumentParser


class SpeechRecognizerNemoProcessArgument(SincromisorArgumentParser):
    """GPU認識サービスの起動設定とモデル固有の組合せを検証する。"""

    model: Literal["nemo", "parakeet"] = "parakeet"
    host: str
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

    @model_validator(mode="after")
    def validate_decoder_options(self) -> Self:
        """ReazonSpeech専用の復号を要求したままParakeetを起動するのを防ぐ。"""
        if self.model == "parakeet":
            incompatible = [
                name
                for enabled, name in (
                    (
                        self.proper_noun_context_biasing_enable,
                        "SINCRO_RECOGNIZER_PROPER_NOUN_CONTEXT_BIASING_ENABLE",
                    ),
                    (
                        self.proper_noun_nbest_enable,
                        "SINCRO_RECOGNIZER_PROPER_NOUN_NBEST_ENABLE",
                    ),
                )
                if enabled
            ]
            if incompatible:
                raise ValueError("Parakeetで使えない設定: " + ", ".join(incompatible))
        return self

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """共通引数にモデル選択と認識サービスの設定を加える。"""
        super().set_args(parser=parser)
        cls.add_argument(
            parser=parser,
            cmd_name="--model",
            env_name="SINCRO_RECOGNIZER_MODEL",
            default="parakeet",
            help="GPU音声認識モデル（nemo / parakeet）",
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
