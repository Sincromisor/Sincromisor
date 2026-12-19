"""Wire constants for the live speech-to-speech WebSocket."""
import json

IN_RATE = 16000
OUT_RATE = 24000
JSON = b"\x00"
PCM = b"\x01"
EOS = b"\x03"

WRITE_THRESHOLDS = dict.fromkeys(
    ("en2ja", "ja2en", "en2ko", "ko2en", "zh2ja", "ja2zh", "zh2ko", "ko2zh"), 0.2
)
WRITE_THRESHOLDS.update(en2zh=0.5, zh2en=0.5)


def pack_json(**fields):
    return JSON + json.dumps(fields, ensure_ascii=False).encode("utf-8")


def unpack_json(frame):
    if frame[:1] != JSON:
        raise ValueError("expected a binary JSON control frame")
    try:
        fields = json.loads(frame[1:].decode("utf-8"))
    except (UnicodeError, ValueError, RecursionError) as exc:
        raise ValueError("invalid JSON control frame") from exc
    if not isinstance(fields, dict):
        raise ValueError("the JSON control frame must be an object")
    return fields
