"""共通13音声を照合して複製し、対話認識用の短い返事・低音量・雑音を加える。"""

import argparse
import json
import os
import shutil
from pathlib import Path

import numpy as np
from gemma_transcription import checked_pcm
from generate import LINES, RATE, synthesize, write_clip

BASE_CASES = set(LINES) | {
    "character-noise",
    "character-echo",
    "correction-34",
    "correction-70",
}
EXTRA_CASES = {
    "backchannel-yes",
    "backchannel-no",
    "quiet-name",
    "whisper-name",
    "noise-only",
}


def main() -> None:
    """音声の種類を記録し、雑音だけの入力には空の原稿を明示する。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--engine", required=True)
    args = parser.parse_args()
    records = json.loads((args.base / "manifest.json").read_text())
    if records.keys() != BASE_CASES:
        raise ValueError("共通13音声が必要")
    os.umask(0o077)
    args.output.mkdir(exist_ok=False)
    for name, record in records.items():
        checked_pcm(args.base, name, record)
        record["source"] = "合成音声"
        for ext in (".pcm", ".wav"):
            shutil.copyfile(args.base / (name + ext), args.output / (name + ext))
    records["character-noise"]["source"] = "合成音声と人工雑音"
    for name, line in (("backchannel-yes", "うん。"), ("backchannel-no", "ううん。")):
        pcm = synthesize(args.engine, line)
        records[name] = dict(
            write_clip(args.output, name, pcm, pcm), reference=line, source="合成音声"
        )
    clean = np.fromfile(args.base / "name.pcm", dtype="<i2")
    quiet = np.rint(clean * 0.1).astype("<i2")
    records["quiet-name"] = dict(
        write_clip(args.output, "quiet-name", quiet, quiet),
        reference=records["name"]["reference"],
        source="合成音声を20 dB減衰",
    )
    whispered = synthesize(args.engine, records["name"]["reference"], style=22)
    records["whisper-name"] = dict(
        write_clip(args.output, "whisper-name", whispered, whispered),
        reference=records["name"]["reference"],
        source="ささやきの合成音声",
    )
    noise = np.random.default_rng(261129).normal(0, 240, 3 * RATE).astype("<i2")
    records["noise-only"] = dict(
        write_clip(args.output, "noise-only", None, noise),
        reference="",
        source="人工雑音",
    )
    (args.output / "manifest.json").write_text(
        json.dumps(records, ensure_ascii=False, indent=2) + "\n"
    )


if __name__ == "__main__":
    main()
