"""Mecari常駐ワーカーの出力を後続のクエリ変換処理へ渡す型付きモデル。"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

type MecariPronKind = Literal["speech", "silence", "empty", "unknown"]
type MecariSilenceLevel = Literal["short", "medium", "long", "generic"]


class MecariPronPart(BaseModel):
    """トークン内の1発音単位。

    `accent_type` はこの発音部分内でのモーラ単位の下げ核位置を表す（0は当該部分に核なし、
    N>=1はこの発音部分の先頭から第Nモーラの直後で下がる）。`has_accent=False` はアクセント予測
    そのものの欠落を表し、平板型予測（`has_accent=True, accent_type=0`）とは区別する。
    """

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    pronunciation: str
    moras: list[str]
    kind: MecariPronKind
    silence_level: MecariSilenceLevel | None = None
    has_accent: bool
    phrase_start: bool
    accent_type: int = Field(ge=0)
    is_foreign_script: bool


class MecariToken(BaseModel):
    """原文UTF-8バイト範囲と正規化後表記・発音部分を対応付けるトークン。

    `orig_byte_begin` と `orig_byte_end` は原文UTF-8バイト列上の `[begin, end)` である。
    「14:30」のように1トークンが複数アクセント句へ分かれる場合、`pron_parts` に複数要素が入る。
    """

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    leading_whitespace: str
    surface: str
    normalized_surface: str
    orig_byte_begin: int = Field(ge=0)
    orig_byte_end: int = Field(ge=0)
    norm_byte_begin: int = Field(ge=0)
    norm_byte_end: int = Field(ge=0)
    is_semiotic: bool
    pron_parts: list[MecariPronPart]


class MecariAnalysisResult(BaseModel):
    """1文のMecari解析結果。原文との対応、発音、句境界、核位置、休止・無音を保持する。"""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    input_text: str
    normalized_text: str
    trailing_whitespace: str
    tokens: list[MecariToken]
    model_version: str

    @property
    def has_speech_moras(self) -> bool:
        """音声として読み上げ可能なモーラを1つ以上含むか返す。"""
        return any(
            part.kind == "speech" and len(part.moras) > 0
            for token in self.tokens
            for part in token.pron_parts
        )

    @property
    def has_unknown_pron(self) -> bool:
        """未知発音(`*`)を含むか返す。"""
        return any(
            part.kind == "unknown" for token in self.tokens for part in token.pron_parts
        )
