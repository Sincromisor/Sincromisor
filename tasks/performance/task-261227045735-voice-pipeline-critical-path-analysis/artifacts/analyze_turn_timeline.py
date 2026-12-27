"""中央ログを時刻と要求識別子で照合し、ターン単位の遅延分布を求める。"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from pathlib import Path

type Row = dict[str, object]

PREWARM_SECONDS = 10
REQUIRED = (
    "speech_endpoint",
    "recognition_execution",
    "conversation_processing",
    "synthesis_delivery",
    "outbound_first_audio_sent",
)
STAGE_FIELDS = (
    "silence_ms",
    "turn_inference_ms",
    "alignment_wait_ms",
    "pending_ms",
    "queue_wait_ms",
    "execution_ms",
    "ttft_ms",
    "phrase_aggregation_ms",
    "first_phrase_send_ms",
    "audio_query_ms",
    "ttfa_ms",
    "buffer_ready_ms",
    "outbound_queue_wait_ms",
    "first_rtp_ms",
    "gpu_restore_ms",
)


def number(value: object) -> float | None:
    """ログの数値文字列と生の数値を統一する。欠損や非有限値は None とする。"""
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return None
    try:
        result = float(value)
    except ValueError:
        return None
    return result if math.isfinite(result) else None


def identifier(value: object) -> str | None:
    """数値 ID と文字列 ID を同じキーとして扱う。"""
    if value is None or value in ("", "null"):
        return None
    return str(value)


def truth(value: object) -> bool:
    """JSON の真値と VictoriaLogs の真値文字列を判定する。"""
    return value is True or value == "true"


def timestamp(row: Row) -> datetime | None:
    """ログ時刻を UTC に統一する。時刻が欠損した行は照合に使えない。"""
    value = row.get("_time") or row.get("timestamp") or row.get("time")
    if not isinstance(value, str):
        return None
    try:
        result = datetime.fromisoformat(value)
    except ValueError:
        return None
    return result.astimezone(UTC) if result.tzinfo else None


def iso(value: datetime | None) -> str | None:
    """UTC ISO 8601 形式で時刻を出力する。"""
    return value.isoformat() if value else None


def elapsed(start: datetime | None, end: datetime | None) -> float | None:
    """二つのログ時刻の差をミリ秒で返す。"""
    return (end - start).total_seconds() * 1000 if start and end else None


def before(end: datetime | None, duration: float | None) -> datetime | None:
    """終了ログから計測済みの経過時間を引いて開始時刻を推定する。"""
    return (
        end - timedelta(milliseconds=duration) if end and duration is not None else None
    )


def normalize(row: Row) -> Row:
    """本文が JSON オブジェクトとして格納されたログも展開する。"""
    message = row.get("_msg") or row.get("message")
    if isinstance(message, str) and message.startswith("{"):
        try:
            message = json.loads(message)
        except json.JSONDecodeError:
            # 通常の本文は解析対象外。
            return row
    return {**message, **row} if isinstance(message, dict) else row


def matching(rows: list[Row], name: str) -> list[Row]:
    """イベント名または RTC の段階名で抽出する。"""
    return [r for r in rows if r.get("event") == name or r.get("stage") == name]


def first(rows: list[Row], name: str, *, confirmed: bool = False) -> Row:
    """時刻順の候補から初回イベントを選ぶ。"""
    return next(
        (r for r in matching(rows, name) if not confirmed or truth(r.get("confirmed"))),
        {},
    )


def first_request(rows: list[Row], key: str) -> Row:
    """要求番号がある場合は最小番号を優先し、同番号なら時刻順とする。"""
    return min(
        rows,
        key=lambda r: (
            number(r.get(key)) if number(r.get(key)) is not None else math.inf
        ),
        default={},
    )


def measurements(row: Row, *fields: str) -> Row:
    """指定された数値項目だけを出力する。"""
    return {field: number(row.get(field)) for field in fields}


def stages(rows: list[Row]) -> dict[str, Row]:
    """確定認識と最初の音声要求に属する主要段階を選択する。"""
    received = first_request(matching(rows, "synthesis_received"), "request_number")
    request = identifier(received.get("request_number"))
    if request is None:
        request = identifier(
            first_request(
                matching(rows, "synthesis_delivery")
                + matching(rows, "synthesis_processing"),
                "request_number",
            ).get("request_number")
        )
    synthesis = [
        r
        for r in rows
        if (request is None or identifier(r.get("request_number")) == request)
        and r.get("outcome") != "started"
    ]
    delivery = first(synthesis, "synthesis_delivery") or first(
        synthesis, "synthesis_processing"
    )
    rtp = first_request(matching(rows, "outbound_first_audio_sent"), "request_id")
    chunks = [
        r
        for r in matching(rows, "synthesizer_result_received")
        if number(r.get("chunk_sequence")) == 0
    ]
    chunk = first_request(chunks, "request_id")
    if rtp and identifier(chunk.get("request_id")) != identifier(rtp.get("request_id")):
        chunk = next(
            (
                r
                for r in chunks
                if identifier(r.get("request_id")) == identifier(rtp.get("request_id"))
            ),
            {},
        )
    return {
        "speech_endpoint": first(rows, "speech_endpoint"),
        "recognition_request_sent": first(
            rows, "recognition_request_sent", confirmed=True
        ),
        "recognition_execution": first(rows, "recognition_execution", confirmed=True),
        "recognizer_result_received": first(
            rows, "recognizer_result_received", confirmed=True
        ),
        "processor_request_sent": first(rows, "processor_request_sent", confirmed=True),
        "conversation_processing": first(rows, "conversation_processing"),
        "processor_result_received": next(
            (
                r
                for r in matching(rows, "processor_result_received")
                if truth(r.get("voice_text_present"))
            ),
            {},
        ),
        "synthesis_received": received,
        "synthesis_delivery": delivery,
        "synthesizer_result_received": chunk,
        "outbound_first_audio_sent": rtp,
    }


def restore_metrics(restores: list[Row], endpoint: datetime | None, stt: Row) -> Row:
    """共有復帰ログを時間で推定照合する。復帰時間はキュー待ちと重複し得る。"""
    end = timestamp(stt)
    candidates = []
    window_start = endpoint or before(end, number(stt.get("execution_ms")))
    if window_start and end:
        for row in restores:
            finish = timestamp(row)
            start = before(finish, number(row.get("duration_ms")))
            if (
                finish
                and start
                and start <= end
                and finish >= window_start - timedelta(seconds=PREWARM_SECONDS)
            ):
                candidates.append((row, finish >= window_start))
    return {
        "gpu_restore_ms": sum(number(r.get("duration_ms")) or 0 for r, _ in candidates),
        "gpu_restore_in_turn": any(in_turn for _, in_turn in candidates),
        "gpu_restore_count": len(candidates),
    }


def stage_metrics(selected: dict[str, Row], rows: list[Row]) -> Row:
    """サービスの計測値から開始・完了および初回句の内訳を求める。"""
    endpoint, stt, llm, delivery, rtp = (selected[k] for k in REQUIRED)
    request = selected["recognition_request_sent"]
    result = {
        **measurements(
            endpoint,
            "silence_samples",
            "silence_ms",
            "turn_inference_ms",
            "alignment_wait_ms",
        ),
        "reason": endpoint.get("reason"),
        **measurements(request, "pending_ms", "extraction_count"),
        **measurements(stt, "queue_wait_ms", "execution_ms"),
        **measurements(llm, "ttft_ms"),
        **measurements(rtp, "buffer_ready_ms", "first_rtp_ms"),
        "outbound_queue_wait_ms": number(rtp.get("queue_wait_ms")),
        "cache": delivery.get("cache"),
        "ttfa_ms": number(delivery.get("ttfa_ms")),
        "synthesis_duration_ms": number(delivery.get("duration_ms")),
        "generation": number(rtp.get("generation")),
        "request_id": identifier(rtp.get("request_id")),
        "request_number": identifier(
            selected["synthesis_received"].get("request_number")
            or delivery.get("request_number")
        ),
    }
    for source, target in (
        ("response_time", "first_phrase_send_ms"),
        ("query_time", "query_time_ms"),
    ):
        value = number(llm.get(source))
        result[target] = value * 1000 if value is not None else None
    ttft, phrase = result["ttft_ms"], result["first_phrase_send_ms"]
    result["phrase_aggregation_ms"] = (
        max(0.0, phrase - ttft)
        if isinstance(ttft, float) and isinstance(phrase, float)
        else None
    )
    received_at = timestamp(selected["synthesis_received"])
    delivered_at = timestamp(delivery)
    for name in ("audio_query", "synthesis"):
        candidates = []
        for row in matching(rows, "synthesis_operation"):
            if row.get("stage") != name:
                continue
            request_number = identifier(row.get("request_number"))
            at = timestamp(row)
            # 番号なしの旧ログは初回要求の時間範囲で照合する。
            if request_number is not None:
                belongs = request_number == result["request_number"]
            else:
                belongs = bool(
                    received_at
                    and delivered_at
                    and at
                    and received_at <= at <= delivered_at
                )
            if belongs:
                candidates.append(row)
        operation = candidates[0] if candidates else {}
        duration = number(operation.get("duration_ms"))
        result[f"{name}_ms"] = duration
        result[f"{name}_outcome"] = operation.get("outcome")
        result[f"{name}_completed_at"] = iso(timestamp(operation))
        result[f"{name}_started_at"] = iso(before(timestamp(operation), duration))
    return result


def summarize_turn(
    key: tuple[str, str], rows: list[Row], restores: list[Row], agents: list[Row]
) -> Row:
    """主要段階が欠損したターンにも観測済みの値を残す。"""
    selected = stages(rows)
    endpoint = timestamp(selected["speech_endpoint"])
    rtp = timestamp(selected["outbound_first_audio_sent"])
    metrics = stage_metrics(selected, rows)
    stt = selected["recognition_execution"]
    start = before(timestamp(stt), number(stt.get("execution_ms")))
    silence = number(metrics["silence_ms"])
    delta = elapsed(endpoint, rtp)
    missing = [name for name in REQUIRED if not timestamp(selected[name])]
    if silence is None or silence < 0:
        missing.append("silence_ms")
    if delta is not None and delta < 0:
        missing.append("chronology")
    partial = [
        r
        for r in matching(rows, "recognition_execution")
        if r.get("confirmed") in (False, "false")
    ]
    inference = matching(rows, "turn_inference")
    llm = selected["conversation_processing"]
    llm_start = before(timestamp(llm), number(metrics["query_time_ms"]))
    agent_candidates = [
        r
        for r in agents
        if identifier(r.get("session_id")) == key[0]
        and llm_start
        and timestamp(llm)
        and timestamp(r)
        and llm_start <= timestamp(r) <= timestamp(llm)
    ]
    return {
        "session_id": key[0],
        "speech_id": key[1],
        **metrics,
        **{f"{name}_at": iso(timestamp(row)) for name, row in selected.items()},
        "endpoint_at": iso(endpoint),
        "first_rtp_sent_at": iso(rtp),
        "speech_end_at": iso(before(endpoint, silence)),
        "recognition_start_at": iso(start),
        "recognition_queued_at": iso(before(start, number(stt.get("queue_wait_ms")))),
        "conversation_start_at": iso(llm_start),
        "endpoint_to_first_rtp_ms": delta,
        "speech_end_to_first_rtp_ms": silence + delta
        if silence is not None and delta is not None
        else None,
        "missing_stages": missing,
        "missing_optional_stages": [
            name
            for name, row in selected.items()
            if name not in REQUIRED and not timestamp(row)
        ],
        "turn_inferences": [
            {
                "at": iso(timestamp(r)),
                "accepted": truth(r.get("accepted")),
                **measurements(r, "probability", "elapsed_ms"),
            }
            for r in inference
        ],
        "observed_waits_ms": {
            "endpoint_to_recognition_request": elapsed(
                endpoint, timestamp(selected["recognition_request_sent"])
            ),
            "recognition_result_to_processor_request": elapsed(
                timestamp(selected["recognizer_result_received"]),
                timestamp(selected["processor_request_sent"]),
            ),
            "processor_result_to_synthesis_received": elapsed(
                timestamp(selected["processor_result_received"]),
                timestamp(selected["synthesis_received"]),
            ),
            "synthesis_result_to_rtp": elapsed(
                timestamp(selected["synthesizer_result_received"]), rtp
            ),
        },
        "outcomes": {
            name: row.get("outcome")
            for name, row in selected.items()
            if "outcome" in row
        },
        "turn_inference_count": len(inference),
        "turn_inference_rejected_count": sum(
            r.get("accepted") in (False, "false") for r in inference
        ),
        "partial_stt_count": len(partial),
        "partial_stt_max_queue_wait_ms": max(
            (v for r in partial if (v := number(r.get("queue_wait_ms"))) is not None),
            default=None,
        ),
        "partial_stt_total_execution_ms": sum(
            number(r.get("execution_ms")) or 0 for r in partial
        ),
        **restore_metrics(restores, endpoint, stt),
        "agent_stream": [
            {
                **measurements(r, "ttft_ms", "duration_ms"),
                "outcome": r.get("outcome"),
                "at": iso(timestamp(r)),
            }
            for r in agent_candidates
        ],
    }


def distribution(values: list[float]) -> Row:
    """線形補間で標本の P50 と P95 を計算する。"""
    values = sorted(values)

    def percentile(p: float) -> float | None:
        if not values:
            return None
        position = (len(values) - 1) * p
        low = math.floor(position)
        return values[low] + (values[math.ceil(position)] - values[low]) * (
            position - low
        )

    return {
        "count": len(values),
        "min": min(values, default=None),
        "p50": percentile(0.5),
        "p95": percentile(0.95),
        "max": max(values, default=None),
    }


def analyze(rows: list[Row], session_id: str | None = None) -> Row:
    """全行を二巡してシーケンス ID を解決し、完全ターンの分布を集計する。"""
    rows = [normalize(r) for r in rows]
    rows.sort(key=lambda r: timestamp(r) or datetime.max.replace(tzinfo=UTC))
    sequences = {}
    for row in rows:
        session, speech, sequence = (
            identifier(row.get(k)) for k in ("session_id", "speech_id", "sequence_id")
        )
        if session and speech and sequence:
            sequences[session, sequence] = speech
    relevant = set(REQUIRED) | {
        "turn_inference",
        "recognition_request_sent",
        "recognizer_result_received",
        "processor_request_sent",
        "processor_result_received",
        "synthesis_received",
        "synthesis_operation",
        "synthesis_processing",
        "synthesizer_result_received",
    }
    groups = defaultdict(list)
    for row in rows:
        session, speech, sequence = (
            identifier(row.get(k)) for k in ("session_id", "speech_id", "sequence_id")
        )
        speech = speech or sequences.get((session, sequence))
        if row.get("event") not in relevant and row.get("stage") not in relevant:
            continue
        if session and speech and (session_id is None or session == session_id):
            groups[session, speech].append(row)
    restores = [
        r
        for r in matching(rows, "recognizer_model_offload")
        if r.get("action") == "restore_to_cuda"
    ]
    agents = matching(rows, "agent_stream")
    turns = [
        summarize_turn(key, group, restores, agents) for key, group in groups.items()
    ]
    turns.sort(
        key=lambda t: (
            t["endpoint_at"]
            or t["recognition_request_sent_at"]
            or t["conversation_start_at"]
            or t["first_rtp_sent_at"]
            or "",
            t["session_id"],
            t["speech_id"],
        )
    )
    complete = [t for t in turns if not t["missing_stages"]]

    def stats(group: list[Row]) -> Row:
        return {
            field: distribution(
                [v for t in group if (v := number(t[field])) is not None]
            )
            for field in ("speech_end_to_first_rtp_ms", "endpoint_to_first_rtp_ms")
        }

    def stage_stats(group: list[Row]) -> Row:
        return {
            field: distribution(
                [v for t in group if (v := number(t[field])) is not None]
            )
            for field in STAGE_FIELDS
        }

    return {
        "method": "各ターンの E2E 標本から P50/P95 を計算する。サービス単体 P95 の合算は禁止。",
        "turns": turns,
        "incomplete_turns": {
            "count": len(turns) - len(complete),
            "by_stage": dict(
                Counter(stage for t in turns for stage in t["missing_stages"])
            ),
        },
        "overall": stats(complete),
        "overall_stages": stage_stats(complete),
        "by_session": {
            s: stats([t for t in complete if t["session_id"] == s])
            for s in sorted({t["session_id"] for t in turns})
        },
        "by_cache": {
            "generated": stats([t for t in complete if t["cache"] == "generated"]),
            "cached": stats([t for t in complete if t["cache"] in ("redis", "s3")]),
        },
        "by_cache_stages": {
            "generated": stage_stats(
                [t for t in complete if t["cache"] == "generated"]
            ),
            "cached": stage_stats(
                [t for t in complete if t["cache"] in ("redis", "s3")]
            ),
        },
        "by_gpu_restore": {
            "steady": stats([t for t in complete if not t["gpu_restore_count"]]),
            "with_gpu_restore": stats([t for t in complete if t["gpu_restore_count"]]),
        },
    }


def main() -> None:
    """JSONL を読み込み、集計結果を標準出力または指定ファイルへ書く。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input")
    parser.add_argument("--session-id")
    parser.add_argument("--format", choices=("json", "markdown"), default="json")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    lines = (
        sys.stdin.read()
        if args.input == "-"
        else Path(args.input).read_text(encoding="utf-8")
    )
    report = analyze(
        [json.loads(line) for line in lines.splitlines() if line.strip()],
        args.session_id,
    )
    output = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)
    if args.format == "markdown":
        output = (
            "# ターン遅延集計\n\n"
            + str(report["method"])
            + "\n\n```json\n"
            + output
            + "\n```"
        )
    if args.output:
        args.output.write_text(output + "\n", encoding="utf-8")
    else:
        sys.stdout.write(output + "\n")


if __name__ == "__main__":
    main()
