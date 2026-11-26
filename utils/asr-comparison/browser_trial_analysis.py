"""重複試行の受信連続性と、第一声を補う直列対照の成立条件を照合する。"""

import json
from itertools import pairwise
from pathlib import Path

from input_validity import input_validity


def receive_continuity(turn: dict) -> dict | None:
    """同じ受信ストリームの増分を返す。欠測や統計のリセットを0件に置き換えない。"""
    rows = turn.get("input_observation", {}).get("receive", [])
    if len(rows) < 2:
        return None
    keys = ("packets", "lost", "concealed", "samples", "jitter_delay", "jitter_count")
    if any(row.get(key) is None for row in rows for key in keys):
        return None
    if any(row["id"] != rows[0]["id"] for row in rows):
        return None
    # packetsLostは遅着で減り得る。その他の累積値の後退は同じ観測窓として扱えない。
    if any(b[k] < a[k] for a, b in pairwise(rows) for k in keys if k != "lost"):
        return None
    delta = {key: rows[-1][key] - rows[0][key] for key in keys}
    return {
        "start_browser_ms": rows[0]["browser_ms"],
        "end_browser_ms": rows[-1]["browser_ms"],
        **delta,
        "max_poll_gap_ms": max(
            b["browser_ms"] - a["browser_ms"] for a, b in pairwise(rows)
        ),
        "concealment_observed": delta["concealed"] > 0,
    }


def overlap_evidence(run: dict, events: list[dict]) -> dict | None:
    """前応答のテロップ継続と次の認識・前の合成の実行区間を別々に調べる。"""
    if run.get("mode") != "overlap" or len(run["turns"]) != 2:
        return None
    first, second = run["turns"]
    actual = input_validity(second).get("first_voiced")
    started = actual["browser_ms"] + actual["uncertainty_ms"] if actual else None
    telops = first.get("telop_wire", [])
    # テロップはRTPの音声IDではないため、この窓も第2応答の第一声に転用しない。
    playback = bool(
        second.get("overlapping")
        and started is not None
        and any(row["browser_ms"] > started for row in telops)
        and any(
            row["browser_ms"] >= started and row["peak"] >= 0.002
            for row in second.get("playback", [])
        )
    )
    synth = [
        (e["wall_ms"] - e["duration_ms"], e["wall_ms"])
        for e in events
        if e.get("speech_id") == first["speech_id"]
        and e.get("event") == "synthesis_processing"
        and e.get("outcome") == "success"
    ]
    recognition = [
        e
        for e in events
        if e.get("speech_id") == second["speech_id"]
        and e.get("event") == "recognition_execution"
    ]
    shared = sum(
        max(0, min(hi, e["wall_ms"]) - max(lo, e["wall_ms"] - e["execution_ms"]))
        for lo, hi in synth
        for e in recognition
    )
    return {
        "previous_playback_continued": playback,
        "recognition_during_previous_playback": bool(telops)
        and any(
            r["browser_ms"] < telops[-1]["browser_ms"]
            for r in second.get("user_wire", [])
        ),
        "synthesis_recognition_overlap_ms": shared if synth and recognition else None,
        "recognition_execution_ms": [e["execution_ms"] for e in recognition],
        "recognition_queue_wait_ms": [e["queue_wait_ms"] for e in recognition],
        "receive_continuity": receive_continuity(second),
    }


def serial_reference(path: Path, run: dict, conditions: dict) -> dict:
    """条件・素材が一致し必須観測を満たした直列試行だけを第一声の対照にする。"""
    reference = json.loads(path.read_text())
    browser = json.loads((path.parent / reference["browser"]).read_text())
    if (
        reference["conditions"] != conditions
        or browser.get("mode") != "serial"
        or reference["browser_exit_code"] != 0
        or len(reference["turns"]) != len(run["turns"])
        or [(t["fixture"], t["input"]["pcm_sha256"]) for t in browser["turns"]]
        != [(t["fixture"], t["input"]["pcm_sha256"]) for t in run["turns"]]
        or any(not all(t["observed"].values()) for t in reference["turns"])
        or any(t["phrase_to_output_ms"] is None for t in reference["turns"])
    ):
        raise ValueError("直列対照の条件・素材・必須観測が一致しない")
    return {
        "trial_id": reference["trial_id"],
        "phrase_to_output_ms": [t["phrase_to_output_ms"] for t in reference["turns"]],
    }


def trial_failures(records: list[dict], events: list[dict]) -> list[str]:
    """入力・輸送・サービス・観測の問題を併記し、モデル失敗へ一括変換しない。"""
    failures = set()
    for record in records:
        status = record["input_validity"]["status"]
        if status == "observation_missing":
            failures.add("input_observation_missing")
        elif status != "valid":
            failures.add(status)
        if not record["observed"]["rtc_connected"]:
            failed = any(
                r["state"] in {"disconnected", "failed", "closed"}
                for r in record.get("connection_states", [])
            )
            failures.add(
                "rtc_transport_failure" if failed else "rtc_observation_missing"
            )
        if not all(record["observed"].values()):
            failures.add("required_observation_missing")
    if any(
        e.get("outcome") in {"error", "failed", "failure", "timeout"} for e in events
    ):
        failures.add("service_failure")
    return sorted(failures)
