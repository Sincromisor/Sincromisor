"""認識器を個別に起動し、同じ逐次入力で字幕・処理時間・資源を測る。"""

import argparse
import hashlib
import json
import os
import subprocess
import time
import wave
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, wait
from importlib.metadata import version
from pathlib import Path

import numpy as np
from asr_score import score
from gemma_transcription import checked_pcm
from gemma_trial_server import gpu_info, usage
from measure_browser import read_pairs
from stream_replay import updates


def load(
    engine: str, model: Path | None
) -> tuple[Callable[[], Callable[[bytes, bool], str]], dict]:
    """認識器は試行で共有し、差分を受ける関数とその状態は発話ごとに作り直す。"""
    if engine == "parakeet":
        from parakeet_trial import load_parakeet

        if model is None:
            raise ValueError("DeNA版の.nemoファイルが必要")
        return load_parakeet(model)
    if engine == "kodama":
        from cpu_caption_probe import CaptionModel, caption_decoder

        if model is None:
            raise ValueError("Kodamaのモデルディレクトリが必要")
        files = [*sorted((model / "onnx").glob("*.onnx*")), model / "tokenizer.json"]
        assets = {}
        for path in files:
            with path.open("rb") as stream:
                assets[str(path.relative_to(model))] = hashlib.file_digest(
                    stream, "sha256"
                ).hexdigest()
        caption = CaptionModel(model)
        return lambda: caption_decoder(caption), {
            "assets_sha256": assets,
            "threads_intra_inter": [4, 1],
            "provider": caption.encoder.get_providers(),
            "onnxruntime": version("onnxruntime"),
            "tokenizers": version("tokenizers"),
            "numpy": np.__version__,
        }

    import torch
    from huggingface_hub import try_to_load_from_cache
    from sincro_models import SpeechExtractorResult
    from speech_recognizer_nemo.SpeechRecognizerNemo.SpeechRecognizerNemoWorker import (
        SpeechRecognizerNemoWorker,
    )

    asset = try_to_load_from_cache(
        "reazon-research/reazonspeech-nemo-v2", "reazonspeech-nemo-v2.nemo"
    )
    if not isinstance(asset, str) or os.environ.get("HF_HUB_OFFLINE") != "1":
        raise ValueError("NeMoは準備済みのモデルをオフラインで使う")
    with Path(asset).open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    worker = SpeechRecognizerNemoWorker()
    param = next(worker.s2t.model.parameters())
    if param.device.type != "cuda":
        raise ValueError("NeMoがGPUを使用していない")

    def new_decoder() -> Callable[[bytes, bool], str]:
        pcm = bytearray()

        def decode(chunk: bytes, final: bool) -> str:
            pcm.extend(chunk)
            request = SpeechExtractorResult(
                session_id="asr-trial",
                start_at=0,
                confirmed=final,
                voice=np.frombuffer(bytes(pcm), dtype="<i2"),
            )
            result, _ = worker.recognize(request)
            return result.result_text()

        return decode

    return new_decoder, {
        "model": "reazon-research/reazonspeech-nemo-v2",
        "revision": Path(asset).parent.name,
        "sha256": digest,
        "decoder": "RNN-T",
        "strategy": worker.s2t.model.cfg.decoding.strategy,
        "dtype": str(param.dtype),
        "gpu_device": str(param.device),
        "dictionary": False,
        "threads_intra_inter": [
            torch.get_num_threads(),
            torch.get_num_interop_threads(),
        ],
        "torch": torch.__version__,
        "nemo": version("nemo-toolkit"),
    }


def sample_process() -> dict:
    """現在の試験プロセスのRSS・CPU累積時間とGPU全体の使用量を採取する。"""
    with Path("/proc/self/status").open() as stream:
        rss = next(int(line.split()[1]) for line in stream if line.startswith("VmRSS:"))
    return {
        "cpu_us": time.process_time_ns() // 1000,
        "ns": time.monotonic_ns(),
        "ram_bytes": rss * 1024,
        "gpu_mib": gpu_info()[2],
    }


def hardware(gpu: str, total: int, before: int) -> dict:
    """測定プロセスに見える機材・CPU割当とロード直前のGPU全体使用量を保存する。"""
    group = Path("/sys/fs/cgroup") / Path(
        "/proc/self/cgroup"
    ).read_text().strip().removeprefix("0::/")
    return {
        "gpu": gpu,
        "gpu_total_mib": total,
        "gpu_uuid": subprocess.check_output(
            ["nvidia-smi", "-i", "0", "--query-gpu=uuid", "--format=csv,noheader"],
            text=True,
        ).strip(),
        "gpu_before_load_mib": before,
        "ram_total_kib": read_pairs(Path("/proc/meminfo"))["MemTotal"],
        "allowed_cpus": sorted(os.sched_getaffinity(0)),
        "cpu_max": (group / "cpu.max").read_text().strip(),
        "cpu_model": next(
            line.split(":", 1)[1].strip()
            for line in Path("/proc/cpuinfo").read_text().splitlines()
            if line.startswith("model name")
        ),
        "cpu_topology": subprocess.check_output(
            ["lscpu", "-p=CPU,Core,Socket"], text=True
        ),
    }


def measure(
    pool: ThreadPoolExecutor,
    pcm: bytes,
    decode: Callable[[bytes, bool], str],
    reference: str,
) -> dict:
    """推論スレッドと並行して資源を採り、変化した字幕と全差分の処理時間を結ぶ。"""
    duration = len(pcm) / 32000
    samples = [sample_process()]
    future = pool.submit(list[dict], updates(pcm, decode))
    while not wait([future], timeout=0.05).done:
        samples.append(sample_process())
    samples.append(sample_process())
    events = future.result()
    final = events[-1]
    first = next(
        (
            e["seconds"]
            for e in events
            if e["text"] and not e["final"] and e["seconds"] < duration
        ),
        None,
    )
    return {
        "status": "ok",
        "raw": final["text"],
        "first_partial_seconds": first,
        "final_latency_seconds": final["seconds"] - duration,
        "elapsed_seconds": final["processing_seconds"],
        "rtf": final["processing_seconds"] / duration,
        "events": events,
        "resources": usage(samples),
        "score": score(reference, final["text"]) if reference else None,
    }


def main() -> None:
    """負荷の測定と転写を並行し、素材の照合や推論が失敗した発話にも行を残す。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", choices=["kodama", "nemo", "parakeet"])
    parser.add_argument("inputs", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--model", type=Path)
    parser.add_argument(
        "--warmup-case", help="指定した共通入力を全長で一度認識してから測る"
    )
    args = parser.parse_args()
    manifest = json.loads((args.inputs / "manifest.json").read_text())
    if not manifest:
        raise ValueError("生成記録が空")
    os.umask(0o077)
    args.output.mkdir(exist_ok=False)
    gpu, total, before = gpu_info()
    factory, config = load(args.engine, args.model)
    failures = 0
    with (
        (args.output / "clips.jsonl").open("x") as stream,
        ThreadPoolExecutor(max_workers=1) as pool,
    ):
        if args.warmup_case:
            warmup = checked_pcm(
                args.inputs, args.warmup_case, manifest[args.warmup_case]
            )
            pool.submit(factory(), warmup, True).result()
        idle = [sample_process()]
        time.sleep(1)
        idle.append(sample_process())
        (args.output / "run.json").write_text(
            json.dumps(
                {
                    "engine": args.engine,
                    "config": config,
                    "hardware": hardware(gpu, total, before),
                    "concurrency": 1,
                    "warmup_case": args.warmup_case,
                    "idle": usage(idle),
                },
                indent=2,
            )
        )
        for name, record in manifest.items():
            duration = record["samples"] / 16000
            row = {"case": name, **record, "audio_seconds": duration}
            try:
                pcm = checked_pcm(
                    args.inputs,
                    name,
                    record,
                    noise_only=record.get("source") == "人工雑音",
                )
                row.update(measure(pool, pcm, factory(), record["reference"]))
            except (
                OSError,
                EOFError,
                wave.Error,
                TypeError,
                ValueError,
                RuntimeError,
            ) as exc:
                failures += 1
                row.update(status="error", error=str(exc))
            print(json.dumps(row, ensure_ascii=False), file=stream, flush=True)
    if failures:
        raise SystemExit(f"{failures}件が欠測")


if __name__ == "__main__":
    main()
