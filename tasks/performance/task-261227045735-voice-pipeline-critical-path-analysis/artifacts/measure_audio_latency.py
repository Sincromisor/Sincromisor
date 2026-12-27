"""同一クロックのステレオ録音から発話終了と応答開始の間隔を測る。"""

from __future__ import annotations

import argparse
import json
import math
import wave
from array import array

type Interval = tuple[int, int]
type Row = dict[str, object]

FRAME_MS = 10
MIN_OVERHEAD_MS = -50
MAX_OVERHEAD_MS = 2000


def detect(
    path: str, threshold_dbfs: float
) -> tuple[int, list[Interval], list[Interval]]:
    """左右別に RMS が閾値以上のフレームを半開区間のサンプル番号へ変換する。"""
    if not math.isfinite(threshold_dbfs) or threshold_dbfs > 0:
        raise ValueError("Invalid dBFS threshold")
    threshold = 32768 * 10 ** (threshold_dbfs / 20)
    channels: list[list[Interval]] = [[], []]
    with wave.open(path, "rb") as recording:
        if recording.getnchannels() != 2 or recording.getsampwidth() != 2:
            raise ValueError("Expected stereo 16-bit PCM WAV")
        rate = recording.getframerate()
        size = max(1, round(rate * FRAME_MS / 1000))
        offset = 0
        while data := recording.readframes(size):
            samples = array("h", data)
            if array("H", [1]).tobytes() == b"\x00\x01":
                samples.byteswap()
            count = len(samples) // 2
            for channel in range(2):
                rms = math.sqrt(sum(v * v for v in samples[channel::2]) / count)
                if rms >= threshold:
                    channels[channel].append((offset, offset + count))
            offset += count
    return rate, channels[0], channels[1]


def merge(intervals: list[Interval], gap_samples: float) -> list[Interval]:
    """指定された休止以下の間隔を同一音声区間にまとめる。"""
    if not math.isfinite(gap_samples) or gap_samples < 0:
        raise ValueError("Invalid merge gap")
    merged: list[Interval] = []
    for start, end in intervals:
        if merged and start - merged[-1][1] <= gap_samples:
            merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))
    return merged


def manifest_inputs(manifest: list[Row], detected: list[Interval]) -> list[Interval]:
    """既知の発話終了を優先し、開始が省略された場合は検出区間から推定する。"""
    result = []
    previous = 0
    for row in manifest:
        end = row["speech_end_sample"]
        if not isinstance(end, int) or isinstance(end, bool) or end <= previous:
            raise ValueError("Manifest speech ends must be increasing integers")
        start = row.get("speech_start_sample")
        if start is None:
            start = next((s for s, e in detected if e > previous and s < end), previous)
        if not isinstance(start, int) or not previous <= start < end:
            raise ValueError("Invalid manifest speech start")
        result.append((start, end))
        previous = end
    return result


def pair(inputs: list[Interval], outputs: list[Interval], rate: int) -> list[Row]:
    """次の発話開始までの応答を一度だけ割り当て、発話中の応答も記録する。"""
    result = []
    cursor = 0
    for index, (start, end) in enumerate(inputs):
        next_start = inputs[index + 1][0] if index + 1 < len(inputs) else math.inf
        while cursor < len(outputs) and outputs[cursor][0] < start:
            cursor += 1
        response = None
        if cursor < len(outputs) and outputs[cursor][0] < next_start:
            response = outputs[cursor][0]
            cursor += 1
        delta = response - end if response is not None else None
        result.append(
            {
                "turn_number": index + 1,
                "speech_start_sample": start,
                "speech_end_sample": end,
                "response_start_sample": response,
                "latency_samples": delta,
                "audio_e2e_ms": delta / rate * 1000 if delta is not None else None,
                "early_response": response is not None and response < end,
            }
        )
    return result


def correlate(
    turns: list[Row], timeline: list[Row], manifest: list[Row] | None
) -> None:
    """識別子指定時は ID、その他は時系列順で照合する。欠損行も順番に含める。"""
    indexed = manifest is not None and any(
        "session_id" in row or "speech_id" in row for row in manifest
    )
    for index, turn in enumerate(turns):
        if indexed:
            entry = manifest[index]
            turn.update(
                {k: entry[k] for k in ("session_id", "speech_id") if k in entry}
            )
            matched = next(
                (
                    r
                    for r in timeline
                    if all(
                        str(r.get(k)) == str(entry.get(k))
                        for k in ("session_id", "speech_id")
                    )
                ),
                {},
            )
        else:
            matched = timeline[index] if index < len(timeline) else {}
        server = (
            matched.get("speech_end_to_first_rtp_ms")
            if not matched.get("missing_stages")
            else None
        )
        audio = turn["audio_e2e_ms"]
        overhead = (
            audio - server
            if isinstance(audio, (float, int)) and isinstance(server, (float, int))
            else None
        )
        warnings = []
        if overhead is None:
            warnings.append("missing_comparison")
        elif overhead < MIN_OVERHEAD_MS or overhead > MAX_OVERHEAD_MS:
            warnings.append("clock_or_scale_mismatch")
        if overhead is not None and overhead < 0:
            warnings.append("negative_overhead")
        turn.update(
            {
                "speech_end_to_first_rtp_ms": server,
                "playback_overhead_ms": overhead,
                "warnings": warnings,
                "session_id": matched.get("session_id", turn.get("session_id")),
                "speech_id": matched.get("speech_id", turn.get("speech_id")),
            }
        )


def measure(
    path: str,
    *,
    threshold_dbfs: float = -40,
    input_merge_gap_ms: float = 1200,
    output_merge_gap_ms: float = 1500,
    manifest: list[Row] | None = None,
    timeline: list[Row] | None = None,
) -> Row:
    """録音からターンを構築し、任意のサーバー計測結果と突合する。"""
    rate, left, right = detect(path, threshold_dbfs)
    inputs = (
        manifest_inputs(manifest, left)
        if manifest is not None
        else merge(left, input_merge_gap_ms * rate / 1000)
    )
    outputs = merge(right, output_merge_gap_ms * rate / 1000)
    turns = pair(inputs, outputs, rate)
    if timeline is not None:
        correlate(turns, timeline, manifest)
    return {
        "sample_rate": rate,
        "frame_ms": FRAME_MS,
        "turns": turns,
        "unmatched_input_count": sum(t["audio_e2e_ms"] is None for t in turns),
        "early_response_count": sum(bool(t["early_response"]) for t in turns),
        "timeline_count_mismatch": timeline is not None and len(timeline) != len(turns),
    }


def main() -> None:
    """録音と任意の JSON を読み、計測結果を出力する。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav")
    parser.add_argument("--manifest", type=argparse.FileType("r", encoding="utf-8"))
    parser.add_argument(
        "--timeline-json", type=argparse.FileType("r", encoding="utf-8")
    )
    parser.add_argument("--threshold-dbfs", type=float, default=-40)
    parser.add_argument("--input-merge-gap-ms", type=float, default=1200)
    parser.add_argument("--output-merge-gap-ms", type=float, default=1500)
    parser.add_argument("--format", choices=("json", "markdown"), default="json")
    parser.add_argument(
        "--output", type=argparse.FileType("w", encoding="utf-8"), default="-"
    )
    args = parser.parse_args()
    manifest = json.load(args.manifest) if args.manifest else None
    timeline = json.load(args.timeline_json)["turns"] if args.timeline_json else None
    report = measure(
        args.wav,
        threshold_dbfs=args.threshold_dbfs,
        input_merge_gap_ms=args.input_merge_gap_ms,
        output_merge_gap_ms=args.output_merge_gap_ms,
        manifest=manifest,
        timeline=timeline,
    )
    output = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)
    if args.format == "markdown":
        output = "# 同時録音の遅延計測\n\n```json\n" + output + "\n```"
    args.output.write(output + "\n")


if __name__ == "__main__":
    main()
