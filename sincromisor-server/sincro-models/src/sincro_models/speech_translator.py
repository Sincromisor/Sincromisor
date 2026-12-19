"""音声翻訳WebSocketの初期化・制御・下りイベントの通信契約。"""

from typing import Literal, Self

import msgpack
from pydantic import BaseModel, ConfigDict, Field, model_validator

type TranslationDirection = Literal["ja2en", "en2ja", "ja2ja", "en2en"]
type TranslatorErrorCode = Literal[
    "invalid_request",
    "translator_busy",
    "engine_error",
    "protocol_error",
    "translator_unavailable",
    "session_timeout",
]
type TranslatorEventType = Literal["ready", "text", "audio", "late", "done", "error"]


class MessagePackDecodeError(ValueError):
    """MessagePackのバイト列を復号できなかったことを示す。"""


class _MessagePackModel(BaseModel):
    """Goとの通信では未知キーを無視し、既定値のある項目も必須とする。"""

    model_config = ConfigDict(strict=True, extra="ignore", hide_input_in_errors=True)

    def to_msgpack(self) -> bytes:
        """欠損値も含め全フィールドをMessagePackへ変換する。"""
        packed = msgpack.packb(self.model_dump(), use_bin_type=True)
        if not isinstance(packed, bytes):
            raise TypeError("MessagePack encoder returned non-bytes")
        return packed

    @classmethod
    def from_msgpack(cls, packed: bytes) -> Self:
        """必須キーの省略と暗黙の型変換を拒否する。"""
        try:
            decoded: object = msgpack.unpackb(packed, raw=False)
        except ValueError, TypeError, msgpack.UnpackException:
            raise MessagePackDecodeError("Invalid MessagePack") from None
        if (
            not isinstance(decoded, dict)
            or not cls.model_fields.keys() <= decoded.keys()
        ):
            raise ValueError("Missing MessagePack fields")
        return cls.model_validate(decoded)


class SpeechTranslatorInitializeRequest(_MessagePackModel):
    """初回フレームの入力音声形式と任意の固定声色見本を検証する。"""

    session_id: str = Field(min_length=1)
    direction: TranslationDirection
    input_sampling_rate: int = Field(default=16000, ge=16000, le=16000)
    input_sample_bytes: int = Field(default=2, ge=2, le=2)
    input_channels: int = Field(default=1, ge=1, le=1)
    voice_sample: bytes | None = None
    voice_sample_sampling_rate: int | None = None

    @model_validator(mode="after")
    def validate_sample(self) -> Self:
        """見本指定と16kHz s16leの長さ・レートの対応を確認する。"""
        if self.voice_sample is None:
            if self.voice_sample_sampling_rate is not None:
                raise ValueError("Unexpected sample rate")
        elif (
            not 32000 <= len(self.voice_sample) <= 320000
            or len(self.voice_sample) % 2
            or self.voice_sample_sampling_rate != 16000
        ):
            raise ValueError("Invalid voice sample")
        return self


class SpeechTranslatorControlRequest(BaseModel):
    """PCMとは別のJSONテキストフレームで話し終えを通知する。"""

    model_config = ConfigDict(strict=True, extra="forbid", hide_input_in_errors=True)
    type: Literal["finish"]


class SpeechTranslatorEvent(_MessagePackModel):
    """下りイベントの種別ごとに有効なペイロードを検証する。"""

    event_type: TranslatorEventType
    sequence: int = Field(ge=1, le=2**63 - 1)
    text: str | None = None
    audio_pcm: bytes | None = None
    audio_sampling_rate: int | None = None
    late: bool | None = None
    error_code: TranslatorErrorCode | None = None

    @model_validator(mode="after")
    def validate_payload(self) -> Self:
        """種別に対応する項目のみ値を許し、音声と文字列の上限を確認する。"""
        fields = {
            "text": self.text is not None,
            "audio": self.audio_pcm is not None
            and self.audio_sampling_rate is not None,
            "late": self.late is not None,
            "error": self.error_code is not None,
        }
        if any(
            present != (kind == self.event_type) for kind, present in fields.items()
        ):
            raise ValueError("Invalid event payload")
        if (self.audio_pcm is None) != (self.audio_sampling_rate is None):
            raise ValueError("Incomplete audio payload")
        if self.text is not None and not 0 < len(self.text.encode("utf-8")) <= 16384:
            raise ValueError("Invalid text length")
        if self.audio_pcm is not None and (
            not 0 < len(self.audio_pcm) <= 262144
            or len(self.audio_pcm) % 2
            or self.audio_sampling_rate != 24000
        ):
            raise ValueError("Invalid audio payload")
        return self
