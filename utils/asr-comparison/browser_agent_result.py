"""要求受付の区間を使い、発話IDのないAgent操作を保存履歴と台帳へ照合する。"""

from datetime import datetime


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
