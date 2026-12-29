# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
from typing import Any, Literal

import msgpack
from pydantic import BaseModel, Field

from .ChatHistory import ChatHistory, ChatMessage

# 認証済み話者ロールの固定語彙。Go調停器からTextProcessor・AgentServerへ伝播する。
SpeakerRole = Literal["admin", "member", "guest"]


# Go pipeline coordinatorで生成され、
# TextProcessorProcessに送られる。
# 発話と音声認識が未完了であっても処理が行われることを前提とする。
class TextProcessorRequest(BaseModel):
    # セッションのID。接続している間は同じ値となる。
    session_id: str
    # SpeechExtractorResultを送信するごとに割り振られるID。
    sequence_id: int = 0
    # Go調停器が世代内で1から単調増加採番する生成試行ID。
    # from_msgpack では必須項目として検証し、TextProcessorResult へそのまま引き継ぐ。
    attempt_id: int = Field(default=1, ge=1, le=2**63 - 1, strict=True)
    # 発話が(request_messageの生成が)完了していたらTrue、
    # 未完了ならFalse。
    confirmed: bool = False
    # 認証済み話者ロール（固定語彙: admin / member / guest）。
    # from_msgpack では必須項目として検証し、未知値を拒否する。
    speaker_role: SpeakerRole = "member"
    # 会話履歴
    history: ChatHistory
    request_message: ChatMessage

    @classmethod
    def from_msgpack(cls, pack: bytes) -> TextProcessorRequest:
        """MessagePackの要求を履歴・メッセージ・話者ロールごと検証する。復号・モデル検証の失敗は伝播する。"""
        contents = msgpack.unpackb(pack)
        if "attempt_id" not in contents:
            raise ValueError("Missing attempt_id")
        if "speaker_role" not in contents:
            raise ValueError("Missing speaker_role")
        return TextProcessorRequest(**contents)

    def __msgpack_pack(self, obj):
        if isinstance(obj, ChatHistory):
            return obj.model_dump()
        if isinstance(obj, ChatMessage):
            return obj.model_dump()
        return obj

    def to_msgpack(self) -> bytes:
        pack: Any | None = msgpack.packb(
            {
                "session_id": self.session_id,
                "sequence_id": self.sequence_id,
                "attempt_id": self.attempt_id,
                "confirmed": self.confirmed,
                "speaker_role": self.speaker_role,
                "history": self.history,
                "request_message": self.request_message,
            },
            default=self.__msgpack_pack,
        )
        assert isinstance(pack, bytes), "msgpack.packb returned non-bytes"
        return pack
