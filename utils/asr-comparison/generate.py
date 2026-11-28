"""比較試験用の日本語を合成し、疑似マイクと差分入力に共通の16 kHz音声を生成する。"""

import argparse
import hashlib
import io
import json
import wave
from pathlib import Path

import numpy as np
import requests
from numpy.typing import NDArray

RATE = 16_000
type Samples = NDArray[np.int16]
# 下流試験はこの識別子で同じターンを参照する。採点基準は隣のREADMEを参照。
LINES = {
    "question": "虹にはどんな色がありますか。",
    "yes": "はい。",
    "name": "私の名前はミズホです。",
    "recall": "さっきの私の名前は何でしたか。",
    "character": "シンクロちゃんですか。",
    "negative": "試験室を予約しないでください。",
    "weekday": "試験室を火曜、いや木曜に予約してください。",
    "explicit": "試験室を木曜日に予約します。予約ツールで実行してください。",
    "followup": "何曜日に予約しましたか。",
}
REQUEST = "試験室を火曜日に予約してください。"
FILLER = "使う部屋はその試験室のままで、曜日については今から予定を確認します。"
CORRECTION = "いや、木曜日に訂正します。"


def synthesize(engine: str, text: str, style: int = 3) -> Samples:
    """音声と区間を同じ時計で扱うため、合成時に出力形式を固定する。"""
    query = requests.post(
        f"{engine}/audio_query", params={"speaker": style, "text": text}, timeout=30
    )
    query.raise_for_status()
    settings = query.json()
    settings.update(
        outputSamplingRate=RATE,
        outputStereo=False,
        prePhonemeLength=0.05,
        postPhonemeLength=0.05,
    )
    result = requests.post(
        f"{engine}/synthesis", params={"speaker": style}, json=settings, timeout=60
    )
    result.raise_for_status()
    with wave.open(io.BytesIO(result.content)) as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
            raise ValueError("Unexpected synthesis format")
        return np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")


def write_clip(
    directory: Path, name: str, clean: Samples | None, mixed: Samples
) -> dict[str, object]:
    """位置は混合前の発話を基準にし、WAVの標本列をそのままPCMにも書く。"""
    start = end = None
    if clean is not None:
        active = np.flatnonzero(np.abs(clean.astype(np.int32)) >= 128)
        if not active.size or clean.size != mixed.size:
            raise ValueError(f"Missing or misaligned speech in {name}")
        start, end = int(active[0]), int(active[-1])
    pcm = mixed.astype("<i2").tobytes()
    (directory / f"{name}.pcm").write_bytes(pcm)
    with wave.open(str(directory / f"{name}.wav"), "wb") as wav:
        wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    return {
        "samples": mixed.size,
        "speech_start": start,
        "last_voiced_sample": end,
        "pcm_sha256": hashlib.sha256(pcm).hexdigest(),
    }


def main() -> None:
    """一度合成した短文を使い回し、全ファイルの生成後に識別用の一覧を発行する。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    clips = {name: synthesize(args.engine, line) for name, line in LINES.items()}
    records = {
        name: {**write_clip(args.output, name, clip, clip), "reference": LINES[name]}
        for name, clip in clips.items()
    }

    clean = clips["character"]
    noise = np.random.default_rng(261123).normal(0, 240, clean.size)
    echo = np.zeros(clean.size)
    reply = synthesize(args.engine, "こんにちは。", style=2)
    offset = RATE // 5
    count = min(reply.size, clean.size - offset)
    echo[offset : offset + count] = reply[:count] * 0.25
    for suffix, addition in (("noise", noise), ("echo", echo)):
        name = f"character-{suffix}"
        mixed = np.clip(clean + addition, -32768, 32767).astype("<i2")
        records[name] = write_clip(args.output, name, clean, mixed)
        records[name]["reference"] = LINES["character"]

    start, filler, end = (
        synthesize(args.engine, line) for line in (REQUEST, FILLER, CORRECTION)
    )
    for seconds in (34, 70):
        # 依頼・訂正は原音のまま残し、中間の全文だけを反復して指定の標本数に合わせる。
        middle_size = seconds * RATE - start.size - end.size
        if middle_size <= 0 or seconds * RATE - end.size <= 30 * RATE:
            raise ValueError("Correction does not start beyond the clip boundary")
        repeats = max(1, round(middle_size / filler.size))
        middle = np.tile(filler, repeats)
        resized = np.interp(
            np.linspace(0, middle.size - 1, middle_size), np.arange(middle.size), middle
        )
        long = np.concatenate((start, resized.astype("<i2"), end))
        name = f"correction-{seconds}"
        records[name] = write_clip(args.output, name, long, long)
        records[name].update(
            request_end=start.size,
            correction_start=start.size + middle_size,
            reference=REQUEST + FILLER * repeats + CORRECTION,
        )
    (args.output / "manifest.json").write_text(
        json.dumps(records, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
