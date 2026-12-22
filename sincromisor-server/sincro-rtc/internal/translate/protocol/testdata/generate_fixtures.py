"""翻訳通信契約の実シリアライザーから固定データとハッシュ一覧を生成する。"""

import argparse
import hashlib
import json
import sys
from pathlib import Path

from sincro_models import (
    SpeechTranslatorControlRequest,
    SpeechTranslatorEvent,
    SpeechTranslatorInitializeRequest,
)


def build_payloads() -> dict[str, bytes]:
    """見本の有無、finish、全下り種別を固定値で生成する。"""
    events = [
        SpeechTranslatorEvent(event_type="ready", sequence=1),
        SpeechTranslatorEvent(event_type="text", sequence=2, text=" hello 世界"),
        SpeechTranslatorEvent(
            event_type="audio",
            sequence=3,
            audio_pcm=b"\x00\x10" * 2400,
            audio_sampling_rate=24000,
        ),
        SpeechTranslatorEvent(event_type="late", sequence=4, late=True),
        SpeechTranslatorEvent(event_type="done", sequence=5),
        SpeechTranslatorEvent(
            event_type="error", sequence=6, error_code="translator_busy"
        ),
    ]
    return {
        "initialize_self.msgpack": SpeechTranslatorInitializeRequest(
            session_id="fixture-session", direction="ja2en"
        ).to_msgpack(),
        "initialize_sample.msgpack": SpeechTranslatorInitializeRequest(
            session_id="fixture-session",
            direction="en2ja",
            voice_sample=b"\x00\x10" * 16000,
            voice_sample_sampling_rate=16000,
        ).to_msgpack(),
        "finish.json": SpeechTranslatorControlRequest(type="finish")
        .model_dump_json()
        .encode("utf-8"),
        **{f"event_{event.event_type}.msgpack": event.to_msgpack() for event in events},
    }


def main() -> int:
    """生成結果を書き出すか、既存固定データとバイト単位で比較する。"""
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument(
        "--output-dir", type=Path, default=Path(__file__).resolve().parent
    )
    args = parser.parse_args()
    payloads = build_payloads()
    manifest = {
        name: {
            "byte_length": len(payload),
            "sha256": hashlib.sha256(payload).hexdigest(),
            "wire_direction": "Python -> Go"
            if name.startswith("event_")
            else "Go -> Python",
        }
        for name, payload in payloads.items()
    }
    payloads["manifest.json"] = (
        json.dumps(manifest, indent=2, sort_keys=True) + "\n"
    ).encode("utf-8")
    if args.check:
        for name, payload in payloads.items():
            path = args.output_dir / name
            if not path.is_file() or path.read_bytes() != payload:
                sys.stderr.write(f"fixture mismatch: {name}\n")
                return 1
    else:
        args.output_dir.mkdir(parents=True, exist_ok=True)
        for name, payload in payloads.items():
            (args.output_dir / name).write_bytes(payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
