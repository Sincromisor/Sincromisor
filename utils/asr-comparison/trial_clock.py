"""同じLinuxホストの壁時計と単調時計の対を使い、時刻補正の影響する区間を欠測にする。"""

from itertools import pairwise
from math import isfinite


def map_wall(wall_ms: float, samples: list[dict]) -> float | None:
    """ログ時刻を挟む連続標本からホスト単調時刻を得る。時刻の飛躍・重複は補間しない。"""
    found = []
    for a, b in pairwise(samples):
        a_wall, b_wall = a["wall_ms"], b["wall_ms"]
        if min(a_wall, b_wall) <= wall_ms < max(a_wall, b_wall):
            elapsed = (b["monotonic_ns"] - a["monotonic_ns"]) / 1e6
            # サービスのミリ秒時計の分解能を超える段差は、区間内の発生点を決められない。
            if abs((b_wall - a_wall) - elapsed) > 1:
                return None
            found.append(
                a["monotonic_ns"] / 1e6
                + (wall_ms - a_wall) * elapsed / (b_wall - a_wall)
            )
    return found[0] if len(found) == 1 else None


def browser_to_host(browser_ms: float, turn: dict) -> float | None:
    """発話を挟んだ2回の最短往復の中点を使い、ブラウザー時計をホスト単調時計へ対応付ける。"""
    a, b = turn.get("clock_before"), turn.get("clock_after")
    if (
        not a
        or not b
        or not a["browser_ms"] <= browser_ms <= b["browser_ms"]
        or b["browser_ms"] == a["browser_ms"]
        or any(
            not isfinite(c.get(k, float("nan")))
            for c in (a, b)
            for k in ("browser_ms", "host_monotonic_ms", "round_trip_ms")
        )
        or any(c["round_trip_ms"] < 0 for c in (a, b))
        or a.get("browser_time_origin_ms") != b.get("browser_time_origin_ms")
        or abs(
            (b["host_monotonic_ms"] - a["host_monotonic_ms"])
            - (b["browser_ms"] - a["browser_ms"])
        )
        > (a["round_trip_ms"] + b["round_trip_ms"]) / 2 + 1
    ):
        return None
    frac = (browser_ms - a["browser_ms"]) / (b["browser_ms"] - a["browser_ms"])
    return a["host_monotonic_ms"] + frac * (
        b["host_monotonic_ms"] - a["host_monotonic_ms"]
    )


def wall_window_valid(turn: dict) -> bool:
    """Agent履歴の照合窓に壁時計の補正が入った場合は、時刻だけの帰属を拒否する。"""
    a, b = turn.get("clock_before"), turn.get("clock_after")
    if not a or not b:
        return False
    if any(abs(c.get("wall_discontinuity_ms", 0)) > 1 for c in (a, b)):
        return False
    if not all("host_monotonic_ms" in c for c in (a, b)):
        return False
    wall_delta = b["node_wall_ms"] - a["node_wall_ms"]
    mono_delta = b["host_monotonic_ms"] - a["host_monotonic_ms"]
    return wall_delta > 0 and abs(wall_delta - mono_delta) <= 1
