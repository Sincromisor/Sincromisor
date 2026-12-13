"""条件、版、正常終端と配置間の同一性を検査し、集計値だけを標準出力へ返す。"""

import json
import math
import statistics as stats
import sys
from pathlib import Path

from measure import TEXTS
from placement import MODES, OUT

SUFFIX = "-r_r3-d_csv_075962b7dba3_v2"
VERSIONS = {
    "direct": ("direct", "direct"),
    "standard": ("voicevox", "voicevox-v1" + SUFFIX),
    "mecari": ("mecari", "mecari-q2-m_models-20261212_6ca3ca634323" + SUFFIX),
}


def check_http(folder: Path, data: dict) -> float:
    events = [
        json.loads(line)
        for line in (folder / "service.log").read_text().splitlines()
        if '"audio_query_request"' in line
    ]
    n = data["n"]
    for batch, logs in [(data["warm"], events[:n]), (data["rows"], events[n:])]:
        if sorted(len(TEXTS[r["index"]]) for r in batch) != sorted(
            e["text_length"] for e in logs
        ):
            raise ValueError("解析側の入力件数不一致")
        for e in logs:
            adjusted = int(e["text_length"] == len(TEXTS[2]))
            if (
                e["outcome"] != "success"
                or e["fallback"] is not False
                or e["analyzer_version"] != batch[0]["version"]
                or e["analyzer_mode"] != batch[0]["mode"]
                or e["dictionary_applied_count"] != adjusted
                or e["normalization_applied_count"]
                != (2 if e["analyzer_mode"] == "voicevox" else 1) * adjusted
            ):
                raise ValueError("解析側の版または調整が不一致")
    # 並列時に完了順は保証されない。集合の平均同士の差だけを求める。
    return stats.mean(r["query"] for r in data["rows"]) - stats.mean(
        e["duration_ms"] for e in events[n:]
    )


def read(folder: Path, mode: str, n: int) -> dict:
    data = json.loads((folder / "data.json").read_text())
    if (data["mode"], data["n"], len(data["warm"]), len(data["rows"])) != (
        mode,
        n,
        n,
        24,
    ):
        raise ValueError("構成または件数が不一致")
    source = "direct" if mode == "direct" else "japanese_analyzer"
    version = VERSIONS[mode.split("-")[-1]]
    for number, row in enumerate(data["rows"] + data["warm"], 1):
        if (
            (row["mode"], row["version"]) != version
            or row["number"] != number
            or row["index"] != (number - 1) % 3
            or row["source"] != source
            or row["fallback"] is not False
            or not row["match"]
            or row["cache"] != [1, 1]
            or row["samples"] <= 0
            or not 0 < row["query"] < row["pcm"]
        ):
            raise ValueError(f"合成側の照合失敗 {mode} {n} {number}")
    if mode.startswith("http"):
        data["outer"] = check_http(folder, data)
    peak = json.loads((folder / "peak.json").read_text())
    data["peak"] = list(map(max, peak, data["resident"], data["last"]))
    for field in ("last", "cpu", "peak"):
        if len(data[field]) != 5 or min(data[field]) < 0:
            raise ValueError("資源測定失敗")
    return data


def distribution(rows: list[dict], field: str) -> str:
    values = sorted(row[field] for row in rows)
    return series(
        [
            stats.median(values),
            values[math.ceil(len(values) * 0.95) - 1],
            max(values),
            stats.pstdev(values),
        ]
    )


def series(values: list[float]) -> str:
    return " / ".join(f"{v:.2f}" for v in values)


def system() -> float:
    samples = json.loads((OUT / "system.json").read_text())["samples"]
    totals = [sum(v[-1] for v in sample.values()) for sample in samples]
    for key in ("llama-server", "speech-recognizer", "sincro-voicevox"):
        sys.stdout.write(f"{key} {stats.mean(s[key][-1] for s in samples):.2f}\n")
    sys.stdout.write(f"全体 {series(totals)} 平均 {stats.mean(totals):.2f}\n")
    return stats.mean(totals)


def report(root: Path) -> None:
    seen = {}
    base = system()
    engines = set()
    resources = []
    for n in (1, 4, 8):
        direct = 0.0
        for mode in MODES:
            data = read(root / f"{n}-{mode}", mode, n)
            engines.add(data["pids"][1])
            rows = data["rows"]
            for row in rows + data["warm"]:
                key = (row["mode"], row["index"])
                result = row["digest"], row["samples"]
                if seen.setdefault(key, result) != result:
                    raise ValueError("配置間のクエリまたはサンプル数不一致")
            outside = f"{data['outer']:.2f}" if "outer" in data else "—"
            sys.stdout.write(
                f"| {n} {mode} | {distribution(rows, 'query')} | {distribution(rows, 'pcm')} | {outside} |\n"
            )
            rss = data["last"]
            local = rss[0] + rss[2] + rss[3]
            if mode == "direct":
                direct = local
            extra = local - direct
            resources.append(
                f"| {n} {mode} | {series(data['cpu'])} | {series(rss)} | {series(data['peak'])} | {extra:.2f} ({extra / base * 100:.2f}%) |"
            )
    if len(engines) != 1:
        raise ValueError("エンジンが途中で変更された")
    sys.stdout.write("\n".join(resources) + "\n")


if __name__ == "__main__":
    report(Path(sys.argv[1]))
