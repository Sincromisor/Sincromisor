"""ローカル合成の起動条件を、常駐子への引数とキャッシュの識別情報へ変換する。"""

from argparse import ArgumentParser
from collections.abc import Generator
from dataclasses import dataclass
from threading import Event
from typing import Literal

from pydantic import BaseModel, PositiveInt
from sincro_config import SincromisorArgumentParser
from voice_synthesizer.local_worker import LocalWorker
from voice_synthesizer.voice_stream import AudioBlock


@dataclass(frozen=True)
class LocalEngine:
    """子はサービスが所有し、要求終了時はその反復だけを回収する。"""

    name: str
    worker: LocalWorker
    identity: str | None
    seed: int | None = None

    def audio(self, message: str, cancelled: Event) -> Generator[AudioBlock]:
        """ワーカー契約の48kHz PCMを再変換せず、空の口形列を添えて渡す。"""
        source = self.worker.synthesize(message, cancelled, seed=self.seed)
        try:
            for pcm in source:
                yield AudioBlock(pcm)
        finally:
            source.close()


class IrodoriOptions(BaseModel):
    """配布物で検証可能なMFのQ8_0とデコーダーだけを受け付ける。"""

    irodori_model: Literal["irodori-tts-v5-mf"] = "irodori-tts-v5-mf"
    irodori_threads: PositiveInt = 2
    irodori_low_memory: bool = True
    irodori_codec_decoder: Literal["original", "fast-24k"] = "fast-24k"

    @classmethod
    def add_args(cls, parser: ArgumentParser) -> None:
        """設定値の解釈はこの方式が選ばれるまで遅らせる。"""
        for key, field in cls.model_fields.items():
            SincromisorArgumentParser.add_argument(
                parser,
                "--" + key.replace("_", "-"),
                "SINCRO_" + key.upper(),
                key,
                str(field.default),
            )

    def engine(self) -> LocalEngine:
        """参照音声を使わず、同じ乱数シードと話者指定で読み上げる。"""
        command = [
            "/opt/irodori/worker",
            self.irodori_codec_decoder,
            "--threads",
            str(self.irodori_threads),
            "--precision",
            "int8",
        ]
        if self.irodori_low_memory:
            command.append("--low-memory")
        identity = "irodori-cpu-0.2.1/q8_0/int8/none/seed3/" + self.model_dump_json()
        return LocalEngine("irodori", LocalWorker(command, "none"), identity, seed=3)


class ChibiOptions(BaseModel):
    """選択した精度の読み・合成モデルだけを同一のNode.jsプロセスに常駐させる。"""

    chibi_precision: Literal["int4", "int8"] = "int8"
    chibi_voice: Literal["mio", "yamato"] = "mio"

    @classmethod
    def add_args(cls, parser: ArgumentParser) -> None:
        """起動時の選択に備えて精度と話者を受け取る。"""
        for key, field in cls.model_fields.items():
            SincromisorArgumentParser.add_argument(
                parser,
                "--" + key.replace("_", "-"),
                "SINCRO_" + key.upper(),
                key,
                str(field.default),
            )

    def engine(self) -> LocalEngine:
        """ランタイムの固定カタログは読み・辞書・合成の全資材の版を一意に定める。"""
        command = ["node", "/opt/chibi/worker.mjs", self.chibi_precision]
        identity = (
            "chibi-runtime-0.6.0/yomi+tts/linear2x-v1/speed1/" + self.model_dump_json()
        )
        return LocalEngine("chibi", LocalWorker(command, self.chibi_voice), identity)
