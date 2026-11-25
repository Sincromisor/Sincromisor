"""直列二発話のブラウザー時刻・サービスの処理段階・保存済みの会話を照合する。"""

import json
import sqlite3
import subprocess
from datetime import datetime
from itertools import pairwise
from pathlib import Path

from trial_clock import browser_to_host, map_wall

# 本文を含む汎用ログは持ち出さず、区間と成否の照合に使う既存の属性を選ぶ。
FIELDS = {
    "event",
    "stage",
    "speech_id",
    "sequence_id",
    "sample_offset",
    "confirmed",
    "reason",
    "outcome",
    "voice_text_present",
    "duration_ms",
    "execution_ms",
    "queue_wait_ms",
    "pending_ms",
    "elapsed_ms",
    "server",
    "tool",
    "end_of_response",
}
EVENTS = {
    "speech_endpoint",
    "turn_inference",
    "recognition_execution",
    "agent_request_started",
    "agent_stream",
    "llm_request",
    "memory_operation",
    "mcp_tool_started",
    "mcp_tool_finished",
}
STAGES = {
    "recognition_request_sent",
    "recognizer_result_received",
    "processor_request_sent",
    "processor_result_received",
    "synthesizer_result_received",
}


def session_events(
    groups: dict[str, tuple[str, Path]], since: str, session: str
) -> list[dict]:
    """試行開始以降の一致するセッションだけを選び、UTCミリ秒を共通の参照軸にする。"""
    events = []
    for service, (cid, _) in groups.items():
        output = subprocess.check_output(
            ["docker", "logs", "--since", since, cid],
            text=True,
            stderr=subprocess.STDOUT,
        )
        for line in output.splitlines():
            if not line.startswith("{") or session not in line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if row.get("session_id") != session or (
                row.get("event") not in EVENTS and row.get("stage") not in STAGES
            ):
                continue
            stamp = row.get("timestamp")
            wall_ms = (
                datetime.fromisoformat(stamp).timestamp() * 1000
                if stamp
                else row["time"]
            )
            events.append(
                {
                    "wall_ms": wall_ms,
                    "service": service,
                    **{k: v for k, v in row.items() if k in FIELDS},
                }
            )
    return sorted(events, key=lambda e: e["wall_ms"])


def final_caption(turn: dict, own: list[dict]) -> dict | None:
    """同じIDの順序付き字幕とGoの認識結果を数え、末尾の確定本文が画面に残った時刻を返す。"""
    results = [e for e in own if e.get("stage") == "recognizer_result_received"]
    wire = turn.get("user_wire", [])
    if (
        not wire
        or len(wire) != len(results)
        or [i for i, e in enumerate(results) if e.get("confirmed")] != [len(wire) - 1]
    ):
        return None
    last = wire[-1]
    painted = turn["caption"][-1] if turn["caption"] else None
    if not painted or (painted["message_id"], painted["text"]) != (
        last["message_id"],
        last["text"],
    ):
        return None
    return {
        "received_browser_ms": last["browser_ms"],
        "last_change_browser_ms": painted["browser_ms"],
        "text": last["text"],
        "message_id": last["message_id"],
    }


def agent_result(
    turn: dict,
    trace_events: list[dict],
    history: list,
    calls: list[dict] | None,
    endpoint: dict | None,
) -> dict:
    """直列再生の区間と要求数で発話IDのないMCPとDBの操作を照合する。"""
    before, after = turn.get("clock_before"), turn.get("clock_after")
    # 要求と保存の帰属には発話を挟んだホスト壁時計を使用。区間が重なれば最後に欠測とする。
    lo = before["node_wall_ms"] if before else float("inf")
    hi = after["node_wall_ms"] if after else -float("inf")
    trace = [
        e
        for e in trace_events
        if e["service"] == "agent-server" and lo <= e["wall_ms"] <= hi
    ]
    requests = [e for e in trace if e.get("event") == "agent_request_started"]
    matched = (
        len(requests) == 1
        and endpoint
        and endpoint["wall_ms"] <= requests[0]["wall_ms"]
    )
    writes = [
        e
        for e in trace
        if e.get("stage") == "write_messages" and e.get("outcome") == "success"
    ]
    roles = [
        role
        for role, stamp in history
        if lo <= datetime.fromisoformat(stamp).timestamp() * 1000 <= hi
    ]
    saved = bool(
        matched
        and writes
        and roles.count("user") == 1
        and roles[0] == "user"
        and roles[-1] == "assistant"
    )
    model = bool(
        matched
        and any(
            e.get("event") == "llm_request" and e.get("outcome") == "success"
            for e in trace
        )
    )
    tool_logs = [
        e for e in trace if e.get("event") in {"mcp_tool_started", "mcp_tool_finished"}
    ]
    operations = (
        [c for c in calls if lo <= c["wall_ms"] <= hi]
        if calls is not None and matched
        else None
    )
    tool_observed = operations is not None and len(operations) == sum(
        e["event"] == "mcp_tool_started" for e in tool_logs
    )
    return {
        "tools": operations,
        "tool_stages": tool_logs,
        "history_roles": roles,
        "history_saved_wall_ms": writes[-1]["wall_ms"] if saved else None,
        "observed": {"saved_history": saved, "tools": tool_observed, "model": model},
    }


def playback_intervals(
    turn: dict, endpoint: dict | None, voice: dict | None, samples: list[dict]
) -> dict:
    """処理段階とブラウザーの時計が因果順に対応する場合だけ遅延を返す。"""
    phrase, audio = turn["first_phrase"], turn["audio_start"]
    rate = turn["input"]["sample_rate"]
    start = turn["input"]["scheduled_browser_ms"]
    last = (
        browser_to_host(start + 1000 * turn["input"]["last_voiced_sample"] / rate, turn)
        if start is not None
        else None
    )
    end = map_wall(endpoint["wall_ms"], samples) if endpoint else None
    first = browser_to_host(phrase["browser_ms"], turn) if phrase else None
    voice_host = map_wall(voice["wall_ms"], samples) if voice else None
    # 最短往復の中点でも非対称な通信待ちが残る。前後2点の半往復幅の大きい方を
    # 対応付け誤差として示す（点間の時計は線形）。明らかな順序逆転は欠測のままにする。
    clocks = [turn.get("clock_before"), turn.get("clock_after")]
    uncertainty = (
        max(c["round_trip_ms"] for c in clocks if c is not None) / 2
        if all(c and "round_trip_ms" in c for c in clocks)
        else 0
    )
    onset_delay = phrase_delay = None
    alignment = "unobserved_or_clock_discontinuity"
    if (
        last is not None
        and end is not None
        and voice_host is not None
        and first is not None
        and last <= end <= voice_host <= first + uncertainty
        and end <= first
    ):
        onset_delay, phrase_delay = end - last, first - end
        alignment = "ordered" if voice_host <= first else "within_clock_uncertainty"
    return {
        "clock_alignment": alignment,
        "browser_clock_uncertainty_ms": uncertainty,
        "last_voiced_to_endpoint_ms": onset_delay,
        "endpoint_to_browser_phrase_ms": phrase_delay,
        "phrase_to_output_ms": audio["browser_ms"] - phrase["browser_ms"]
        if audio and phrase
        else None,
    }


def join_turns(
    run: dict,
    events: list[dict],
    db: Path,
    samples: list[dict],
    calls: list[dict] | None,
) -> list[dict]:
    """直列に送った試験入力を既存の発話ID・単調時計・専用スレッドの行に結び付ける。"""
    with sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True) as conn:
        history = conn.execute(
            'SELECT role, "createdAt" FROM mastra_messages WHERE thread_id=? ORDER BY "createdAt", rowid',
            ("sincromisor:" + run["session_id"],),
        ).fetchall()
    records: list[dict] = []
    for turn in run["turns"]:
        sid = turn["speech_id"]
        own = [e for e in events if sid is not None and e.get("speech_id") == sid]
        end_events = [e for e in own if e.get("event") == "speech_endpoint"]
        endpoint = end_events[0] if len(end_events) == 1 else None
        caption = final_caption(turn, own)
        final_seq = [
            e["sequence_id"]
            for e in own
            if e.get("stage") == "recognition_request_sent" and e.get("confirmed")
        ]
        voice = next(
            (
                e
                for e in events
                if e.get("stage") == "processor_result_received"
                and e.get("voice_text_present")
                and e.get("sequence_id") in final_seq
            ),
            None,
        )
        agent = agent_result(turn, events, history, calls, endpoint)
        agent["observed"].update(
            final_caption=bool(caption),
            endpoint=bool(endpoint),
            first_phrase=bool(turn["first_phrase"] and voice),
            non_silent_output=bool(turn["audio_start"]),
        )
        records.append(
            {
                "fixture": turn["fixture"],
                "speech_id": sid,
                "endpoint": endpoint,
                "final_caption": caption,
                **agent,
                **playback_intervals(turn, endpoint, voice, samples),
            }
        )
    # 時計の後退や余分な要求があると、同じ開始・保存を複数発話に割り当て得る。
    windows = [
        (t["clock_before"]["node_wall_ms"], t["clock_after"]["node_wall_ms"])
        for t in run["turns"]
        if t.get("clock_before") and t.get("clock_after")
    ]
    requests = sum(
        e["service"] == "agent-server" and e.get("event") == "agent_request_started"
        for e in events
    )
    if (
        len(windows) != len(records)
        or requests != len(records)
        or any(lo >= hi for lo, hi in windows)
        or any(first[1] >= second[0] for first, second in pairwise(windows))
    ):
        for record in records:
            record["observed"].update(tools=False, model=False, saved_history=False)
            record.update(tools=None, history_saved_wall_ms=None)
    # 別要求・別発話のMCP実行をこの試行の実行0件へ丸めない。
    if calls is not None and sum(len(t["tools"] or []) for t in records) != len(calls):
        for record in records:
            record["observed"]["tools"] = False
    return records
