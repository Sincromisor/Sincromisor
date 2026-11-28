"""同一GPU・同一入力の二試行から、発話別の遅延、文字誤り、資源使用量を集計する。"""

import argparse
import json
import os
import statistics
from itertools import pairwise
from pathlib import Path

from compare_engines import compare
from dialogue_inputs import BASE_CASES, EXTRA_CASES
from parakeet_trial import MODEL, SHA256


def summarize(manifest: dict, directory: Path, engine: str) -> tuple[dict, dict]:
    """測定失敗と正常な空文を区別し、集計は原本の標本・原稿照合後に行う。"""
    run = json.loads((directory / "run.json").read_text())
    config = run["config"]
    expected = (
        (MODEL, SHA256, "TDT")
        if engine == "parakeet"
        else (
            "reazon-research/reazonspeech-nemo-v2",
            "d196d43ad03466ca88beeda4bf5fafb07bab7202d4b663b8e4f12cb0a4381fae",
            "RNN-T",
        )
    )
    if (
        (config["model"], config["sha256"], config["decoder"]) != expected
        or run["engine"] != engine
        or config["dictionary"]
        or config["gpu_device"] != "cuda:0"
        or run["concurrency"] != 1
        or run["warmup_case"] != "question"
    ):
        raise ValueError(f"{engine}のモデル・実行条件が異なる")
    rows = [
        json.loads(line)
        for line in (directory / "clips.jsonl").read_text().splitlines()
    ]
    observed_order = [r["case"] for r in rows]
    observed = set(observed_order)
    if observed_order != [k for k in manifest if k in observed]:
        raise ValueError("入力順または発話の識別子が異なる")
    clips, totals = compare(manifest, rows)
    keys = ("cpu_peak_percent", "ram_peak_bytes", "gpu_peak_mib")
    for row in rows:
        if row["source"] != manifest[row["case"]]["source"]:
            raise ValueError("素材の種類が異なる")
        if row["status"] == "ok":
            clips[row["case"]].update(
                {
                    k: row[k]
                    for k in ("first_partial_seconds", "final_latency_seconds", "rtf")
                }
            )
            clips[row["case"]]["peak"] = {k: row["resources"][k] for k in keys}
    resources = [r["resources"] for r in rows if r["status"] == "ok"]
    gaps = [
        (b["ns"] - a["ns"]) / 1e6 for r in resources for a, b in pairwise(r["samples"])
    ]
    summary = {
        **totals,
        "config": config,
        "clips": clips,
        "gpu_before_load_mib": run["hardware"]["gpu_before_load_mib"],
        "idle": {k: run["idle"][k] for k in keys},
        "peak": {k: max((r[k] for r in resources), default=None) for k in keys},
        "sampling_median_ms": statistics.median(gaps) if gaps else None,
        "sampling_max_ms": max(gaps, default=None),
    }
    conditions = {
        k: v for k, v in run["hardware"].items() if k != "gpu_before_load_mib"
    }
    conditions.update({k: config[k] for k in ("torch", "nemo", "threads_intra_inter")})
    return summary, conditions


def main() -> None:
    """原稿・転写を含む出力を非公開で保存し、必須測定に欠測があれば終了状態で知らせる。"""
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("manifest", "nemo", "parakeet", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text())
    if manifest.keys() != BASE_CASES | EXTRA_CASES:
        raise ValueError("共通13音声と追加5音声が必要")
    nemo, baseline = summarize(manifest, args.nemo, "nemo")
    candidate, conditions = summarize(manifest, args.parakeet, "parakeet")
    if conditions != baseline or not conditions["gpu_uuid"]:
        raise ValueError("機材または推論環境が一致しない")
    os.umask(0o077)
    with args.output.open("x") as stream:
        json.dump(
            {"nemo": nemo, "parakeet": candidate}, stream, ensure_ascii=False, indent=2
        )
    if any(result["missing_or_failed"] for result in (nemo, candidate)):
        raise SystemExit("必須測定に欠測あり")


if __name__ == "__main__":
    main()
