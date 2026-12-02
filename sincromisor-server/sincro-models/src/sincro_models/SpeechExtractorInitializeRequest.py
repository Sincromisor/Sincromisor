# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
import time
from typing import Any

import msgpack
from pydantic import BaseModel, Field


class SpeechExtractorInitializeRequest(BaseModel):
    """RTCが接続時のPCM形式と採番起点を指定する初期化要求。"""

    session_id: str
    start_at: float = Field(default_factory=time.time)
    voice_sampling_rate: int = 16000
    voice_sample_bytes: int = 2
    voice_channels: int = 1
    # 接続ごとの最初の発話IDと最初の送信前の通番。省略時は新規セッションの起点を使う。
    start_speech_id: int = Field(default=0, strict=True, ge=0, le=2**63 - 1)
    sequence_offset: int = Field(default=0, strict=True, ge=0, lt=2**63 - 1)

    @classmethod
    def from_msgpack(cls, pack) -> SpeechExtractorInitializeRequest:
        """初期化要求のMessagePackを復号して採番起点と入力形式を検証する。不正な入力は例外を返す。"""
        return SpeechExtractorInitializeRequest(**msgpack.unpackb(pack))

    def to_msgpack(self) -> bytes:
        """省略時の既定値を含めて接続初期化データを書き出す。"""
        pack: Any | None = msgpack.packb(
            {
                "session_id": self.session_id,
                "start_at": self.start_at,
                "voice_sampling_rate": self.voice_sampling_rate,
                "voice_sample_bytes": self.voice_sample_bytes,
                "voice_channels": self.voice_channels,
                "start_speech_id": self.start_speech_id,
                "sequence_offset": self.sequence_offset,
            },
        )
        assert isinstance(pack, bytes), "msgpack.packb returned non-bytes"
        return pack
