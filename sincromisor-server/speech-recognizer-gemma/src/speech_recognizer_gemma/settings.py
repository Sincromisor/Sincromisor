"""CPU補助・共通保存の設定に、確定転写先と有限の待機期限を加える。"""

from argparse import ArgumentParser
from typing import ClassVar

from pydantic import Field, HttpUrl
from speech_recognizer_cpu.settings import CPUSettings


class GemmaSettings(CPUSettings):
    """CPU資材は同じ固定版を使い、HTTP転写は専用モデルの接続先へ限定する。"""

    public_bind_default: ClassVar[str] = "speech-recognizer-gemma"
    transcription_url: HttpUrl
    transcription_timeout: float = Field(gt=0, allow_inf_nan=False)

    @classmethod
    def set_args(cls, parser: ArgumentParser) -> None:
        """接続先と期限を起動境界で型付きにし、処理中に環境変数を参照しない。"""
        super().set_args(parser)
        cls.add_argument(
            parser=parser,
            cmd_name="--transcription-url",
            env_name="SINCRO_GEMMA_RECOGNIZER_URL",
            default="http://llama-transcriber:8080/v1",
            help="確定転写用モデルのOpenAI互換API接続先",
        )
        cls.add_argument(
            parser=parser,
            cmd_name="--transcription-timeout",
            env_name="SINCRO_GEMMA_RECOGNIZER_TIMEOUT",
            default=300,
            help="確定HTTPの待機を含む期限（秒）",
        )
