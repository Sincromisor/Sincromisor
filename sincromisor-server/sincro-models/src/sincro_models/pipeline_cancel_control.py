"""音声パイプライン接続内の発話・試行の取消を表す。"""

from collections import deque
from typing import Literal, Self

import msgpack
from pydantic import BaseModel, ConfigDict, Field


class PipelineCancelControl(BaseModel):
    """通常要求と同じWebSocketで送る取消制御。"""

    model_config = ConfigDict(strict=True, extra="forbid")
    control: Literal["cancel"]
    session_id: str = Field(min_length=1)
    speech_id: int = Field(ge=0, le=2**63 - 1)
    attempt_id: int | None = Field(ge=1, le=2**63 - 1)
    reason: Literal["barge_in", "superseded", "client_cancel"]

    @classmethod
    def from_msgpack(cls, pack: bytes) -> Self:
        """必須項目を厳格に復号する。"""
        return cls.model_validate(msgpack.unpackb(pack))

    def to_msgpack(self) -> bytes:
        """制御フレームを符号化する。"""
        packed = msgpack.packb(self.model_dump())
        if not isinstance(packed, bytes):
            raise TypeError("MessagePack encoder returned non-bytes")
        return packed


class CancelTargets:
    """接続単位で直近64件の取消対象をFIFOで保持する。"""

    def __init__(self) -> None:
        self._targets: deque[tuple[int, int | None]] = deque(maxlen=64)

    def add(self, control: PipelineCancelControl) -> None:
        """重複する対象を追加せず保持する。"""
        target = (control.speech_id, control.attempt_id)
        if target not in self._targets:
            self._targets.append(target)

    def matches(self, speech_id: int, attempt_id: int) -> bool:
        """発話全体または指定試行への取消を照合する。"""
        return (speech_id, None) in self._targets or (
            speech_id,
            attempt_id,
        ) in self._targets
