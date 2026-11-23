"""文字起こし試験だけが使う固定版サーバーを起動し、準備時間と同じホスト上の資源を測る。"""

import hashlib
import itertools
import json
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path

import requests
from measure_browser import read_pairs

# 配布Composeの固定版b11804と初期化処理で照合する本体・音声投影器。
IMAGE = "ghcr.io/ggml-org/llama.cpp@sha256:dfe42bda81c6bd53df864dfcf65e2423e9703f9991c238cfa7aaa893063e2977"
ASSETS = {
    "gemma-4-E2B-it-Q4_0.gguf": "8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52",
    "mmproj-gemma-4-E2B-it-Q8_0.gguf": "9406f99c16d68cda4f1f0552192dcc99021ea1fc6d2fd50b1dc3ccf30d04b292",
}
MODEL, PROJECTOR = ASSETS
FLAGS = [
    "--host",
    "0.0.0.0",
    "--model",
    f"/models/{MODEL}",
    "--mmproj",
    f"/models/{PROJECTOR}",
    "--alias",
    "gemma-4-E2B-it",
    "--threads",
    "6",
    "--ctx-size",
    "4096",
    "--n-gpu-layers",
    "99",
    "--parallel",
    "1",
    "--jinja",
    "--reasoning",
    "off",
]


def gpu_info() -> tuple[str, int, int]:
    """試験に割り当てる先頭GPU全体の値をMiBで読む。他プロセスの利用分を含む。"""
    row = subprocess.check_output(
        [
            "nvidia-smi",
            "-i",
            "0",
            "--query-gpu=name,memory.total,memory.used",
            "--format=csv,noheader,nounits",
        ],
        text=True,
        timeout=5,
    )
    name, total, used = row.strip().split(", ")
    return name, int(total), int(used)


def sample(group: Path) -> dict:
    """cgroupのCPU累積値・RAMとGPU使用量を採り、CPUの読取時刻を単調時計で残す。"""
    cpu = read_pairs(group / "cpu.stat")["usage_usec"]
    stamp = time.monotonic_ns()
    return {
        "ns": stamp,
        "cpu_us": cpu,
        "ram_bytes": int((group / "memory.current").read_text()),
        "gpu_mib": gpu_info()[2],
    }


def usage(samples: list[dict]) -> dict:
    """隣接標本から1論理CPUを100%とする使用率を算出し、期間内の観測最大値を返す。"""
    cpu = [
        (b["cpu_us"] - a["cpu_us"]) * 100_000 / (b["ns"] - a["ns"])
        for a, b in itertools.pairwise(samples)
    ]
    return {
        "cpu_peak_percent": max(cpu),
        "ram_peak_bytes": max(s["ram_bytes"] for s in samples),
        "gpu_peak_mib": max(s["gpu_mib"] for s in samples),
        "samples": samples,
    }


def _ready(origin: str) -> None:
    """ロード中の接続拒否と503だけを待ち、準備が整わなければ試行を中止する。"""
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        try:
            response = requests.get(origin + "/health", timeout=2)
            if response.status_code != 503:
                response.raise_for_status()
                if response.json().get("status") == "ok":
                    return
        except requests.ConnectionError:
            pass
        time.sleep(0.1)
    raise TimeoutError("モデルの準備完了を確認できない")


@contextmanager
def trial_server(models: Path):
    """資材を検査して専用コンテナに読み取り専用で渡し、終了時はそのIDだけを停止する。"""
    mounts = []
    for name, expected in ASSETS.items():
        path = (models / name).resolve(strict=True)
        with path.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise ValueError(f"固定版のハッシュと異なる: {name}")
        mounts += ["--mount", f"type=bind,src={path},dst=/models/{name},readonly"]
    gpu, total, before = gpu_info()
    started = time.monotonic()
    cid = subprocess.check_output(
        [
            "docker",
            "run",
            "-d",
            "--pull=never",
            "--rm",
            "--gpus",
            "device=0",
            "-p",
            "127.0.0.1::8080",
            *mounts,
            IMAGE,
            *FLAGS,
        ],
        text=True,
    ).strip()
    try:
        state = json.loads(subprocess.check_output(["docker", "inspect", cid]))[0]
        port = state["NetworkSettings"]["Ports"]["8080/tcp"][0]["HostPort"]
        origin = f"http://127.0.0.1:{port}"
        _ready(origin)
        ready_seconds = time.monotonic() - started
        pid = state["State"]["Pid"]
        group = Path("/sys/fs/cgroup") / Path(
            f"/proc/{pid}/cgroup"
        ).read_text().strip().removeprefix("0::/")
        hardware = {
            "gpu": gpu,
            "gpu_total_mib": total,
            "gpu_before_load_mib": before,
            "ram_total_kib": read_pairs(Path("/proc/meminfo"))["MemTotal"],
            "cpu_topology": subprocess.check_output(
                ["lscpu", "-p=CPU,Core,Socket"], text=True
            ),
            "cpu_model": next(
                s.split(":", 1)[1].strip()
                for s in Path("/proc/cpuinfo").read_text().splitlines()
                if s.startswith("model name")
            ),
            "allowed_cpus": (group / "cpuset.cpus.effective").read_text().strip(),
            "cpu_max": (group / "cpu.max").read_text().strip(),
        }
        yield (
            origin,
            group,
            {
                "image": IMAGE,
                "assets_sha256": ASSETS,
                "server_args": FLAGS,
                "start_to_ready_seconds": ready_seconds,
                "hardware": hardware,
            },
        )
    finally:
        subprocess.run(["docker", "stop", cid], check=True, stdout=subprocess.DEVNULL)
