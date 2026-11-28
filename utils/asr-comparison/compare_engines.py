"""三方式の試行を同一PCMで照合し、再生用の確定文と実測の集計を分けて保存する。"""

import argparse
import json
import os
import statistics
from pathlib import Path

from asr_score import score


def compare(manifest: dict, rows: list[dict]) -> tuple[dict, dict]:
    """同じ発話を二重計上せず、生の出力を再採点する。失敗・欠測は分母から除く。"""
    clips = {}
    times = []
    first = []
    totals = dict.fromkeys(
        ("characters", "substitutions", "deletions", "insertions"), 0
    )
    noise_count = noise_output = 0
    processing = duration = 0.0
    indexed = {row["case"]: row for row in rows}
    if len(indexed) != len(rows) or indexed.keys() - manifest.keys():
        raise ValueError("試行に重複または未知の発話がある")
    for name, ref in manifest.items():
        row = indexed.get(name)
        if row is None:
            clips[name] = {"status": "missing", "error": "試行に行がない"}
            continue
        if any(row[key] != ref[key] for key in ("samples", "pcm_sha256", "reference")):
            raise ValueError(f"試行の標本または原稿が異なる: {name}")
        if row["status"] != "ok":
            clips[name] = {"status": row["status"], "error": row["error"]}
            continue
        if ref.get("source") == "人工雑音" and ref["reference"] == "":
            noise_count += 1
            noise_output += bool(row["raw"])
            result = None
        else:
            result = score(ref["reference"], row["raw"])
            for key in totals:
                totals[key] += result[key]
        clips[name] = {"status": "ok", "raw": row["raw"], "score": result}
        duration += ref["samples"] / 16000
        processing += row["elapsed_seconds"]
        times.append(row.get("final_latency_seconds", row["elapsed_seconds"]))
        if row.get("first_partial_seconds") is not None:
            first.append(row["first_partial_seconds"])
    errors = totals["substitutions"] + totals["deletions"] + totals["insertions"]
    return clips, {
        **totals,
        "cer": errors / totals["characters"] if totals["characters"] else None,
        "success": len(times),
        "noise_count": noise_count,
        "noise_output": noise_output,
        "missing_or_failed": len(manifest) - len(times),
        "audio_seconds": duration,
        "processing_seconds": processing,
        "rtf": processing / duration if times else None,
        "final_latency_median_seconds": statistics.median(times) if times else None,
        "first_partial_count": len(first),
        "first_partial_median_seconds": statistics.median(first) if first else None,
    }


def main() -> None:
    """識別子を共通化して後段へ渡し、機材と資源の原本は非公開出力に残す。"""
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("manifest", "nemo", "kodama", "gemma", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text())
    if not manifest:
        raise ValueError("生成記録が空")
    handoff = {
        name: {k: r[k] for k in ("pcm_sha256", "samples", "reference")}
        for name, r in manifest.items()
    }
    summary = {}
    for engine in ("nemo", "kodama", "gemma"):
        trial = getattr(args, engine)
        run = json.loads((trial / "run.json").read_text())
        if engine == "gemma":
            if run["request_settings"]["model"] != "gemma-4-E2B-it":
                raise ValueError("Gemmaの試行条件が異なる")
            config = {
                k: run[k]
                for k in ("image", "assets_sha256", "server_args", "request_settings")
            }
        else:
            if run["engine"] != engine or run["concurrency"] != 1:
                raise ValueError(f"認識器または同時利用数が異なる: {engine}")
            config = run["config"]
        rows = [
            json.loads(line)
            for line in (trial / "clips.jsonl").read_text().splitlines()
        ]
        clips, metrics = compare(manifest, rows)
        for name, clip in clips.items():
            handoff[name][engine] = clip
        measured = [row["resources"] for row in rows if row.get("resources")]
        keys = ("gpu_peak_mib", "ram_peak_bytes", "cpu_peak_percent")
        summary[engine] = {
            **metrics,
            "hardware": run["hardware"],
            "idle": {k: run["idle"][k] for k in keys},
            "peak": {k: max((r[k] for r in measured), default=None) for k in keys},
            "config": config,
        }
    os.umask(0o077)
    args.output.mkdir(exist_ok=False)
    for name, data in (("transcripts", handoff), ("summary", summary)):
        (args.output / f"{name}.json").write_text(
            json.dumps(data, indent=2, ensure_ascii=False) + "\n"
        )


if __name__ == "__main__":
    main()
