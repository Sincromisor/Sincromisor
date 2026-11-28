"""重複試行の受信連続性と、第一声を補う直列対照の成立条件を照合する。"""

import json
from itertools import pairwise
from pathlib import Path

from input_validity import input_validity
from trial_clock import map_wall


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


def overlap_evidence(
    run: dict, events: list[dict], samples: list[dict] | None = None
) -> dict | None:
    """前応答のテロップ継続と次の認識・前の合成の実行区間を別々に調べる。"""
    if run.get("mode") != "overlap" or len(run["turns"]) != 2:
        return None
    first, second = run["turns"]
    actual = input_validity(second).get("first_voiced")
    started = actual["browser_ms"] + actual["uncertainty_ms"] if actual else None
    telops = first.get("telop_wire", [])
    # 第2応答だけの音を、先行応答の再生継続へ数えない。
    playback_end = min(
        max((row["browser_ms"] for row in telops), default=float("-inf")),
        (second.get("first_phrase") or {}).get("browser_ms", float("inf")),
        (second.get("first_telop") or {}).get("browser_ms", float("inf")),
    )
    playback_start = (first.get("audio_start") or {}).get("browser_ms")
    # テロップはRTPの音声IDではないため、この窓も第2応答の第一声に転用しない。
    playback = bool(
        second.get("overlapping")
        and started is not None
        and any(row["browser_ms"] > started for row in telops)
        and any(
            started <= row["browser_ms"] <= playback_end and row["peak"] >= 0.002
            for row in second.get("playback", [])
        )
    )
    # キャッシュ取得・クエリ作成・保存を実合成の負荷へ数えない。
    # この区間もHTTPとPCM読取りを含み、エンジン内部のCPU実行時間ではない。
    synth = [
        e
        for e in events
        if e.get("speech_id") == first["speech_id"]
        and e.get("event") == "synthesis_operation"
        and e.get("stage") in {"synthesis", "streaming_synthesis"}
        and e.get("outcome") == "success"
    ]
    recognition = [
        e
        for e in events
        if e.get("speech_id") == second["speech_id"]
        and e.get("event") == "recognition_execution"
    ]

    # 所要時間は単調時計なので、終了の壁時計を対応付けてから開始を求める。
    # 壁時計の段差をまたぐ単純な減算は、架空の重複や重複0を作ってしまう。
    def intervals(rows: list[dict], duration: str) -> list[tuple[float, float]]:
        """終了を一意に対応付けられた処理だけを単調時計の区間へ変換する。"""
        result = []
        for row in rows:
            end = map_wall(row["wall_ms"], samples or [])
            if end is not None:
                result.append((end - row[duration], end))
        return result

    synthesized = intervals(synth, "duration_ms")
    recognized = intervals(recognition, "execution_ms")
    intersections = sorted(
        (max(lo, a), min(hi, b))
        for lo, hi in synthesized
        for a, b in recognized
        if max(lo, a) < min(hi, b)
    )
    # 同時に複数の処理が記録されても、同じ重複時間を二度数えない。
    shared = 0.0
    previous_end = float("-inf")
    for lo, hi in intersections:
        shared += max(0, hi - max(lo, previous_end))
        previous_end = max(previous_end, hi)
    complete = (
        bool(synth and recognition)
        and len(synthesized) == len(synth)
        and len(recognized) == len(recognition)
    )
    return {
        "previous_playback_continued": playback,
        "recognition_during_previous_playback": playback_start is not None
        and any(
            playback_start <= r["browser_ms"] <= playback_end
            for r in second.get("user_wire", [])
        ),
        "synthesis_recognition_overlap_ms": shared if complete else None,
        "synthesis_recognition_observed_overlap_ms": shared
        if synthesized and recognized
        else None,
        "processing_clock_complete": complete,
        "recognition_execution_ms": [e["execution_ms"] for e in recognition],
        "recognition_queue_wait_ms": [e["queue_wait_ms"] for e in recognition],
        "receive_continuity": receive_continuity(second),
    }


def serial_reference(path: Path, run: dict, conditions: dict) -> dict:
    """条件・素材が一致し必須観測を満たした直列試行だけを第一声の対照にする。"""
    reference = json.loads(path.read_text())
    browser = json.loads((path.parent / reference["browser"]).read_text())
    # 直列対照はarmNextを呼ばない。重複の開始合図だけは処置側の条件として分ける。
    shared = {k: v for k, v in conditions.items() if k != "overlap_trigger"}
    reference_shared = {
        k: v for k, v in reference["conditions"].items() if k != "overlap_trigger"
    }
    if (
        reference_shared != shared
        or browser.get("mode") != "serial"
        or any(t.get("overlapping") for t in browser["turns"])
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
        "overlap_trigger": browser.get("overlap_trigger", "audio"),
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
