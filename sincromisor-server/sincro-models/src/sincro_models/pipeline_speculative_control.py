"""投機的LLM生成の確定採用通知と失敗通知のWebSocket制御フレームを定義する。"""

from typing import Literal, Self

import msgpack
from pydantic import BaseModel, ConfigDict, Field

SpeculativeFailureReason = Literal[
    "timeout",
    "remote_error",
    "remote_abort",
    "invalid_stream",
    "unexpected_eof",
    "failed",
]


class PipelineCommitControl(BaseModel):
    """確定テキスト一致時に投機的生成の会話履歴採用をTextProcessorへ指示する制御フレーム。"""

    model_config = ConfigDict(strict=True, extra="forbid")
    control: Literal["commit"]
    session_id: str = Field(min_length=1)
    speech_id: int = Field(ge=0, le=2**63 - 1)
    attempt_id: int = Field(ge=1, le=2**63 - 1)

    @classmethod
    def from_msgpack(cls, pack: bytes) -> Self:
        """必須項目を厳格に復号する。"""
        return cls.model_validate(msgpack.unpackb(pack))

    def to_msgpack(self) -> bytes:
        """制御フレームをMessagePackへ符号化する。"""
        packed = msgpack.packb(self.model_dump())
        if not isinstance(packed, bytes):
            raise TypeError("MessagePack encoder returned non-bytes")
        return packed


class PipelineSpeculativeFailed(BaseModel):
    """未コミットの投機的生成が生成段階で失敗した際に接続を維持したままGoへ通知する制御フレーム。"""

    model_config = ConfigDict(strict=True, extra="forbid")
    control: Literal["speculative_failed"]
    session_id: str = Field(min_length=1)
    speech_id: int = Field(ge=0, le=2**63 - 1)
    attempt_id: int = Field(ge=1, le=2**63 - 1)
    reason: SpeculativeFailureReason

    @classmethod
    def from_msgpack(cls, pack: bytes) -> Self:
        """必須項目を厳格に復号する。"""
        return cls.model_validate(msgpack.unpackb(pack))

    def to_msgpack(self) -> bytes:
        """制御フレームをMessagePackへ符号化する。"""
        packed = msgpack.packb(self.model_dump())
        if not isinstance(packed, bytes):
            raise TypeError("MessagePack encoder returned non-bytes")
        return packed
