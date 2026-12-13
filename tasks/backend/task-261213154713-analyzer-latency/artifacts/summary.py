"""原本の件数・方式と版を照合して起動、待ち時間、CPU・RSSを集計する。"""

import json
import logging
import math
import statistics as stats
import sys
from pathlib import Path

LOG = logging.getLogger(__name__)


def read(folder: Path):
    data = json.loads((folder / "data.json").read_text())
    data["peak"] = json.loads((folder / "peak.json").read_text())
    rows = [data["first"], *data["rows"]]
    assert len(rows) == 13
    assert [r["index"] for r in rows] == [0] + [0, 1, 2] * 4
    if data["mode"] == "direct":
        return data
    probe = json.loads((folder / "probe.json").read_text())
    data["start"] = probe["start"]
    events = [
        json.loads(line)
        for line in (folder / "service.log").read_text().splitlines()
        if '"audio_query_request"' in line
    ]
    standard = data["mode"] == "standard"
    plans = [0] * len(rows) if standard else probe["plan"]
    upstream = probe["audio_query" if standard else "accent_phrases_and_sampling_rate"]
    for row, event, plan, engine in zip(rows, events, plans, upstream, strict=True):
        assert event["outcome"] == "success"
        assert event["fallback"] is False
        assert event["analyzer_mode"] == ("voicevox" if standard else "mecari")
        assert row["version"] == event["analyzer_version"]
        adjusted = int(data["mode"] == "adjusted" and row["index"] == 2)
        assert event["dictionary_applied_count"] == adjusted
        assert event["normalization_applied_count"] == adjusted
        row.update(
            plan=plan,
            engine=engine,
            outer=row["query"] - event["duration_ms"],
            other=event["duration_ms"] - plan - engine,
        )
    return data


def report(groups):
    rows = [row for group in groups for row in group["rows"]]
    LOG.info("%s %s", groups[0]["mode"], {r["version"] for r in rows})
    for group in groups:
        LOG.info(
            "setup %.2f ready %.2f model %s first %.2f %.2f",
            group["setup"],
            group["ready"],
            group.get("start"),
            group["first"]["query"],
            group["first"]["pcm"],
        )
    for key in ("query", "pcm", "synthesis", "outer", "plan", "engine", "other"):
        if key not in rows[0]:
            continue
        values = sorted(r[key] for r in rows)
        LOG.info(
            "%s med %.2f p95 %.2f max %.2f sd %.2f mean %.2f",
            key,
            stats.median(values),
            values[math.ceil(0.95 * len(rows)) - 1],
            max(values),
            stats.pstdev(values),
            stats.mean(values),
        )
    for index in range(3):
        case = [r for r in rows if r["index"] == index]
        LOG.info(
            "case %d %.2f %.2f %s",
            index,
            stats.median(r["query"] for r in case),
            stats.median(r["pcm"] for r in case),
            {r["samples"] for r in case},
        )
    for key, fn in [("cpu", sum), ("resident", stats.mean), ("peak", max)]:
        LOG.info(
            "%s %s",
            key,
            [round(fn(v), 2) for v in zip(*(g[key] for g in groups), strict=True)],
        )
    LOG.info("wall %.2f", sum(g["duration"] for g in groups))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    for mode in ("direct", "standard", "raw", "adjusted"):
        groups = [read(f) for f in sorted(Path(sys.argv[1]).glob(f"*-{mode}"))]
        assert len(groups) == 2
        report(groups)
