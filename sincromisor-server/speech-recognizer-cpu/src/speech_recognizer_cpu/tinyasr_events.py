"""TinyASRのC APIイベントを既存認識契約の全文仮説に変換する。"""

from typing import Annotated, Literal

from pydantic import BaseModel, Field, TypeAdapter


class _Word(BaseModel):
    text: str
    join: bool = False


class _Committed(BaseModel):
    type: Literal["commit", "replace"]
    words: list[_Word]


class _Partial(BaseModel):
    type: Literal["partial"]
    open: list[_Word]
    tail: list[_Word]


class _EndOfTurn(BaseModel):
    type: Literal["eou"]


_Event = Annotated[_Committed | _Partial | _EndOfTurn, Field(discriminator="type")]
_EVENTS = TypeAdapter(list[_Event])


class TinyASRHypothesis:
    """確定済みの語を保持し、未確定の表示部分を逐次置換する。

    ライブラリ内の文確定イベントは発話終端を意味しない。外側の確定要求まで
    同じ発話の接頭辞として保持し、全文仮説を更新する。
    """

    def __init__(self) -> None:
        self._committed: list[_Word] = []
        self._partial: list[_Word] = []

    def update(self, events: bytes) -> str:
        """API v10のJSONイベント列を解析し、確定済み語と未確定語を連結する。"""
        for event in _EVENTS.validate_json(events):
            if isinstance(event, _Committed):
                if event.type == "replace":
                    self._committed = event.words
                else:
                    self._committed.extend(event.words)
                self._partial = []
            elif isinstance(event, _Partial):
                self._partial = event.open + event.tail
        return self.text()

    def text(self) -> str:
        """結合指定のない語間にはC APIの仕様に従って空白を入れる。"""
        return "".join(
            (" " if index and not word.join else "") + word.text
            for index, word in enumerate(self._committed + self._partial)
        )
