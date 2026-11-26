"""実送出と時計・送信統計から入力成立を判定し、予定だけの試行を採点から除く。"""

from itertools import pairwise


def audio_to_browser(value: float | None, clocks: list[dict]) -> dict | None:
    """実測した音声位置を挟む観測窓の中点と半幅を返す。停止・逆行は跨がない。"""
    if value is None:
        return None
    for a, b in pairwise(clocks):
        da = b["audio_ms"] - a["audio_ms"]
        db = b["browser_ms"] - a["browser_ms"]
        if not a["audio_ms"] <= value < b["audio_ms"]:
            continue
        # currentTimeの量子更新とメインスレッドの遅延を点の精度と取り違えない。
        # 線形進行を仮定せず、観測窓の半幅と2量子を対応誤差として残す。
        error = db / 2 + 16 + a["width_ms"] + b["width_ms"]
        if da <= 0 or db <= 0:
            return None
        if a["state"] != "running" or b["state"] != "running":
            return None
        return {
            "browser_ms": (a["browser_ms"] + b["browser_ms"]) / 2,
            "uncertainty_ms": error,
        }
    return None


def input_validity(turn: dict) -> dict:
    """完送・有声音数・時計の進行・同じRTP送信統計の増分を独立に確認する。"""
    observed = turn.get("input_observation")
    if not observed:
        return {"status": "observation_missing", "last_voiced": None}
    expected = turn["input"]
    clocks = observed["clocks"]
    transport = observed["transport"]
    last = audio_to_browser(observed["last_voiced_audio_ms"], clocks)
    first = audio_to_browser(observed["first_voiced_audio_ms"], clocks)
    if not observed["ended"] or observed["processed_samples"] != expected["samples"]:
        return {"status": "input_incomplete", "last_voiced": None}
    if observed["error"] or observed["voiced_samples"] != expected.get(
        "voiced_samples"
    ):
        return {"status": "input_or_observation_error", "last_voiced": None}
    if not last or not first or len(transport) < 2:
        return {"status": "observation_missing", "last_voiced": None}
    a, b = transport[0], transport[-1]
    transmitted = (
        all(row["id"] == a["id"] for row in transport)
        and b["packets"] > a["packets"]
        and b["bytes"] > a["bytes"]
        and a["energy"] is not None
        and b["energy"] is not None
        and b["energy"] > a["energy"]
        and a["duration"] is not None
        and b["duration"] is not None
        and b["duration"] - a["duration"]
        >= expected["samples"] / expected["sample_rate"]
    )
    # 送出期間の中断は、再開後の完送だけで隠さない。量子化揺れと停止を分ける。
    stopped = False
    anchor = clocks[0]
    for clock in clocks[1:]:
        if clock["audio_ms"] - anchor["audio_ms"] >= 16:
            anchor = clock
        elif (
            clock["browser_ms"] - anchor["browser_ms"] > 500
            and clock["audio_ms"] <= observed["last_voiced_audio_ms"]
        ):
            stopped = True
    return {
        "status": "valid" if transmitted and not stopped else "input_transport_invalid",
        "first_voiced": first,
        "last_voiced": last if transmitted and not stopped else None,
        "transport_observed": transmitted,
        "clock_stopped": stopped,
    }
