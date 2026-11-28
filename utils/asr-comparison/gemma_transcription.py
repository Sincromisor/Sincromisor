"""共通WAVをGemmaで独立に文字起こしし、生の確定文、正解、遅延と同時採取した資源を保存する。"""

import argparse
import base64
import hashlib
import io
import json
import os
import time
import wave
from concurrent.futures import ThreadPoolExecutor, wait
from pathlib import Path

import requests
from asr_score import score
from gemma_trial_server import sample, trial_server, usage

PROMPT = "聞こえた日本語をそのまま文字に起こしてください"
SETTINGS = {
    "model": "gemma-4-E2B-it",
    "temperature": 0,
    "seed": 123,
    "max_tokens": 1024,
    "cache_prompt": False,
    "stream": False,
}
RATE = 16000


def checked_pcm(
    inputs: Path, name: str, record: dict, *, noise_only: bool = False
) -> bytes:
    """採点前に原稿の存在、WAVの形式・全標本、比較用PCMと生成記録の一致を検査する。"""
    reference = record.get("reference")
    if not isinstance(reference, str) or (reference == "") != noise_only:
        raise ValueError("発話には正解原稿、雑音のみの入力には空の原稿が必要")
    with wave.open(str(inputs / f"{name}.wav"), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
            raise ValueError("共通WAVの形式が異なる")
        pcm = wav.readframes(wav.getnframes())
    if (
        len(pcm) != record["samples"] * 2
        or not pcm
        or pcm != (inputs / f"{name}.pcm").read_bytes()
        or hashlib.sha256(pcm).hexdigest() != record["pcm_sha256"]
    ):
        raise ValueError("WAV・PCM・生成記録の標本が一致しない")
    return pcm


def request_body(pcm: bytes) -> dict:
    """原稿を受け取らず、30秒以下の連続したWAV部分を順に一つの利用者メッセージに収める。"""
    parts = [{"type": "text", "text": PROMPT}]
    size = RATE * 2 * 30
    for start in range(0, len(pcm), size):
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav:
            wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            wav.writeframes(pcm[start : start + size])
        parts.append(
            {
                "type": "input_audio",
                "input_audio": {
                    "format": "wav",
                    "data": base64.b64encode(buffer.getvalue()).decode("ascii"),
                },
            }
        )
    return {**SETTINGS, "messages": [{"role": "user", "content": parts}]}


def recognize(origin: str, pcm: bytes) -> dict:
    """全PCMが揃った要求開始から非ストリーム応答の読み取りまでを測り、失敗と空文を区別する。"""
    start = time.monotonic()
    try:
        response = requests.post(
            origin + "/v1/chat/completions", json=request_body(pcm), timeout=180
        )
        elapsed = time.monotonic() - start
        response.raise_for_status()
        body = response.json()
        choice = body["choices"][0]
        raw = choice["message"]["content"]
        if not isinstance(raw, str) or choice["finish_reason"] not in (
            "stop",
            "length",
        ):
            raise ValueError("通常の文字起こしの応答形式と異なる")
        return {
            "status": "ok",
            "raw": raw,
            "finish_reason": choice["finish_reason"],
            "timings": body.get("timings"),
            "elapsed_seconds": elapsed,
        }
    except (
        requests.RequestException,
        KeyError,
        IndexError,
        TypeError,
        ValueError,
    ) as error:
        return {
            "status": "request_error",
            "error": str(error),
            "elapsed_seconds": time.monotonic() - start,
        }


def replay(origin: str, group: Path, pcm: bytes) -> dict:
    """認識と並行して資源を標本化する。境界を挟む最初と最後の標本も保存する。"""
    samples = [sample(group)]
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(recognize, origin, pcm)
        while not wait([future], timeout=0.05).done:
            samples.append(sample(group))
        samples.append(sample(group))
        result = future.result()
    return {**result, "resources": usage(samples)}


def main() -> None:
    """新規の非公開ディレクトリに試行条件と発話単位の結果を残し、欠測時は非ゼロで終了する。"""
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("inputs", "models", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    manifest = json.loads((args.inputs / "manifest.json").read_text())
    if not manifest:
        raise ValueError("空の生成記録")
    os.umask(0o077)
    args.output.mkdir(mode=0o700, exist_ok=False)
    with trial_server(args.models) as (origin, group, run):
        idle = [sample(group)]
        time.sleep(1)
        idle.append(sample(group))
        run.update(instruction=PROMPT, request_settings=SETTINGS, idle=usage(idle))
        (args.output / "run.json").write_text(
            json.dumps(run, ensure_ascii=False, indent=2)
        )
        failed = 0
        with (args.output / "clips.jsonl").open("x") as stream:
            for name, record in manifest.items():
                row = {
                    "case": name,
                    **record,
                    "audio_seconds": record["samples"] / RATE,
                }
                try:
                    pcm = checked_pcm(args.inputs, name, record)
                except (ValueError, OSError, EOFError, wave.Error) as error:
                    row.update(status="input_error", error=str(error))
                else:
                    row.update(replay(origin, group, pcm))
                if row["status"] == "ok":
                    row["score"] = score(record["reference"], row["raw"])
                    row["rtf"] = row["elapsed_seconds"] / row["audio_seconds"]
                else:
                    failed += 1
                print(json.dumps(row, ensure_ascii=False), file=stream, flush=True)
    if failed:
        raise SystemExit(f"{failed}件が未測定。clips.jsonlを参照")


if __name__ == "__main__":
    main()
