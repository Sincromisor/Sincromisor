"""試験発話のブラウザー時刻・サービスの処理段階・保存済みの会話を照合する。"""

import json
import sqlite3
import subprocess
from datetime import datetime
from itertools import pairwise
from pathlib import Path

from browser_agent_result import agent_result
from browser_intervals import playback_intervals
from browser_trial_analysis import receive_continuity
from input_validity import input_validity
from trial_clock import wall_window_valid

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
    "samples",
    "bytes",
    "chunk_index",
    "mora_count",
    "request_id",
    "request_number",
    "cache",
    "operation",
}
EVENTS = {
    "speech_endpoint",
    "browser_diagnostic",
    "websocket_finished",
    "turn_inference",
    "recognition_execution",
    "agent_request_started",
    "agent_stream",
    "llm_request",
    "memory_operation",
    "mcp_tool_started",
    "mcp_tool_finished",
    "synthesis_processing",
    "synthesis_operation",
    "synthesis_received",
    "synthesis_generated",
    "synthesis_delivery",
    "synthesis_engine_complete",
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


def join_turns(
    run: dict,
    events: list[dict],
    db: Path,
    samples: list[dict],
    calls: list[dict] | None,
) -> list[dict]:
    """試験入力を既存の発話ID・単調時計・専用スレッドの行に結び付ける。"""
    with sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True) as conn:
        history = conn.execute(
            'SELECT role, "createdAt" FROM mastra_messages WHERE thread_id=? ORDER BY "createdAt", rowid',
            ("sincromisor:" + run["session_id"],),
        ).fetchall()
    records: list[dict] = []
    requests = [
        e
        for e in events
        if e["service"] == "agent-server" and e.get("event") == "agent_request_started"
    ]
    for index, turn in enumerate(run["turns"]):
        sid = turn["speech_id"]
        own = [e for e in events if sid is not None and e.get("speech_id") == sid]
        end_events = [e for e in own if e.get("event") == "speech_endpoint"]
        endpoint = end_events[0] if len(end_events) == 1 else None
        caption = final_caption(turn, own)
        voice = _voice_event(own, events)
        # 重複時のブラウザー観測窓は重なるため、連続したAgent受付で帰属を分ける。
        # 1入力1要求を全体で確認し、余分な要求があれば後段で全帰属を無効にする。
        agent_turn = turn
        if run.get("mode") == "overlap" and len(requests) == len(run["turns"]):
            hi = (
                requests[index + 1]["wall_ms"] - 0.001
                if index + 1 < len(requests)
                else turn["clock_after"]["node_wall_ms"]
            )
            agent_turn = {
                **turn,
                "clock_before": {"node_wall_ms": requests[index]["wall_ms"]},
                "clock_after": {"node_wall_ms": hi},
            }
        agent = agent_result(agent_turn, events, history, calls, endpoint)
        agent["observed"].update(_browser_observations(turn, caption, endpoint, voice))
        intervals = playback_intervals(turn, endpoint, voice, samples)
        agent["observed"]["clock_intervals"] = all(
            intervals[k] is not None
            for k in ("last_voiced_to_endpoint_ms", "endpoint_to_browser_phrase_ms")
        )
        agent["observed"]["output_interval"] = (
            bool(turn.get("overlapping"))
            or intervals["phrase_to_output_ms"] is not None
        )
        records.append(
            {
                "fixture": turn["fixture"],
                "speech_id": sid,
                "connection_states": turn.get("connection_states", []),
                "endpoint": endpoint,
                "final_caption": caption,
                **agent,
                **intervals,
                "telop_wire": turn.get("telop_wire", []),
                "playback": turn.get("playback", []),
                "receive_stats": turn.get("input_observation", {}).get("receive", []),
                "receive_continuity": receive_continuity(turn),
                "service_failed": any(
                    e.get("outcome") in {"error", "failure", "failed", "timeout"}
                    for e in own
                ),
            }
        )
    _invalidate_ambiguous_agents(run, events, records, calls)
    return records


def _invalidate_ambiguous_agents(
    run: dict, events: list[dict], records: list[dict], calls: list[dict] | None
) -> None:
    """余分な要求・時計の段差・台帳不一致があれば履歴とツールの帰属を取り消す。"""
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
        or not all(wall_window_valid(t) for t in run["turns"])
        or requests != len(records)
        or any(lo >= hi for lo, hi in windows)
        or (
            run.get("mode") != "overlap"
            and any(first[1] >= second[0] for first, second in pairwise(windows))
        )
    ):
        for record in records:
            record["observed"].update(tools=False, model=False, saved_history=False)
            record.update(tools=None, history_saved_wall_ms=None)
    # 別要求・別発話のMCP実行をこの試行の実行0件へ丸めない。
    if calls is not None and sum(len(t["tools"] or []) for t in records) != len(calls):
        for record in records:
            record["observed"]["tools"] = False


def _browser_observations(
    turn: dict, caption: dict | None, endpoint: dict | None, voice: dict | None
) -> dict:
    """入力・字幕・接続・モーラ・混合音を別の成立条件として保持する。"""
    return {
        "final_caption": bool(caption),
        "endpoint": bool(endpoint),
        "first_phrase": bool(turn["first_phrase"] and voice),
        "non_silent_output": bool(turn["audio_start"])
        if not turn.get("overlapping")
        else bool(turn.get("first_telop"))
        and any(
            p["peak"] >= 0.002 and p["browser_ms"] >= turn["first_telop"]["browser_ms"]
            for p in turn.get("playback", [])
        ),
        "input_progress": input_validity(turn)["status"] == "valid",
        "rtc_connected": any(
            r["state"] == "connected" for r in turn.get("connection_states", [])
        )
        and not any(
            r["state"] in {"disconnected", "failed", "closed"}
            for r in turn.get("connection_states", [])
        ),
        "mora": any(
            row.get("mora", {}).get("new_text") and row["mora"].get("text")
            for row in turn.get("telop_wire", [])
        ),
        "receive_transport": receive_continuity(turn) is not None,
    }


def _voice_event(own: list[dict], events: list[dict]) -> dict | None:
    """確定認識の連番に対応する最初の読み上げ句だけを選ぶ。"""
    final_seq = [
        e["sequence_id"]
        for e in own
        if e.get("stage") == "recognition_request_sent" and e.get("confirmed")
    ]
    return next(
        (
            e
            for e in events
            if e.get("stage") == "processor_result_received"
            and e.get("voice_text_present")
            and e.get("sequence_id") in final_seq
        ),
        None,
    )
