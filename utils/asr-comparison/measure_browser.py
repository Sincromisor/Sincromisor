"""専用Composeプロジェクトの二発話を再生し、同一ホストの資源・段階記録を試行に結び付ける。"""

import argparse
import http.client
import json
import os
import shutil
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

from join_browser import join_turns, session_events


def service_groups(project: str) -> dict[str, tuple[str, Path]]:
    """起動済みの対象だけを名前で選び、コンテナIDをホストのcgroup v2へ対応付ける。"""
    rows = subprocess.check_output(
        [
            "docker",
            "ps",
            "--no-trunc",
            "--filter",
            f"label=com.docker.compose.project={project}",
            "--format",
            '{{.ID}} {{.Label "com.docker.compose.service"}}',
        ],
        text=True,
    )
    selected = {}
    for row in rows.splitlines():
        cid, name = row.split()
        if (
            name
            not in {
                "sincro-rtc",
                "sincro-frontend",
                "voice-synthesizer",
                "sincro-voicevox",
                "text-processor",
                "llama-server",
                "agent-server",
                "speech-extractor",
            }
            and "recognizer" not in name
        ):
            continue
        if name.startswith("consul-"):
            continue
        if name in selected:
            raise ValueError("同名サービスの複数レプリカは区別できない")
        root = Path("/sys/fs/cgroup")
        systemd = root / "system.slice" / f"docker-{cid}.scope"
        selected[name] = (cid, systemd if systemd.exists() else root / "docker" / cid)
    if not {"sincro-rtc", "speech-extractor", "agent-server"} <= selected.keys():
        raise ValueError("対象のローカルComposeサービスが見つからない")
    return selected


def read_pairs(path: Path) -> dict[str, int]:
    """procfs・cgroupのキーと整数を読み、単位の解釈は呼出側に委ねる。"""
    result = {}
    for line in path.read_text().splitlines():
        key, value, *_ = line.split()
        result[key.rstrip(":")] = int(value)
    return result


def resource_sample(groups: dict[str, tuple[str, Path]], gpu: str | None) -> dict:
    """CPU累積値、サービスのメモリ、ホスト空き資源、GPU全体の使用量を同じ時刻帯に読む。"""
    start = time.monotonic_ns()
    mem = read_pairs(Path("/proc/meminfo"))
    cpu = [int(n) for n in Path("/proc/stat").read_text().splitlines()[0].split()[1:9]]
    services = {}
    for name, (_, group) in groups.items():
        if not (group / "cpu.stat").is_file():
            services[name] = None
            continue
        services[name] = {
            "cpu_usec": read_pairs(group / "cpu.stat")["usage_usec"],
            "memory_bytes": int((group / "memory.current").read_text()),
            "oom_kill": read_pairs(group / "memory.events")["oom_kill"],
        }
    vram = None
    if gpu:
        output = subprocess.run(
            [gpu, "--query-gpu=index,memory.used", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if output.returncode == 0:
            vram = {
                i.strip(): int(m.strip())
                for line in output.stdout.splitlines()
                for i, m in [line.split(",")]
            }
    return {
        "wall_ms": time.time_ns() / 1e6,
        "monotonic_ns": time.monotonic_ns(),
        "read_ns": time.monotonic_ns() - start,
        "cpu_busy_seconds": (sum(cpu) - cpu[3] - cpu[4]) / os.sysconf("SC_CLK_TCK"),
        "available_kib": mem["MemAvailable"],
        "swap_used_kib": mem["SwapTotal"] - mem["SwapFree"],
        "gpu_used_mib": vram,
        "services": services,
    }


def fixture_snapshot(url: str) -> dict:
    """試験専用ループバックの観測APIを読む。認証をリダイレクト先へ転送しない。"""
    target = urlsplit(url)
    if (
        target.scheme != "http"
        or target.hostname not in {"localhost", "127.0.0.1", "::1"}
        or target.path != "/calls"
    ):
        raise ValueError("ループバックの試験用/callsを指定すること")
    conn = http.client.HTTPConnection(target.hostname, target.port, timeout=5)
    try:
        conn.request(
            "GET",
            target.path,
            headers={"Authorization": "Bearer " + os.environ["SINCRO_TRIAL_MCP_TOKEN"]},
        )
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError(f"試験MCPの読取に失敗 ({response.status})")
        return json.loads(response.read())
    finally:
        conn.close()


def main() -> None:
    """外部から準備した実サービスへ接続し、新規の非公開ディレクトリにだけ記録する。"""
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("project", "origin", "inputs", "output", "database"):
        parser.add_argument("--" + option, required=True)
    parser.add_argument("--calls-url", required=True)
    parser.add_argument("--gpu-command", default=shutil.which("nvidia-smi"))
    parser.add_argument("fixtures", nargs="*", default=["name", "recall"])
    args = parser.parse_args()
    os.umask(0o077)
    output = Path(args.output)
    output.mkdir(mode=0o700, exist_ok=False)
    groups = service_groups(args.project)
    initial = fixture_snapshot(args.calls_url)
    since = datetime.now(UTC).isoformat()
    script = Path(__file__).with_name("browser_probe.ts")
    browser_file = output / "browser.json"
    with (output / "resources.jsonl").open("x") as stream:

        def sample() -> None:
            print(
                json.dumps(resource_sample(groups, args.gpu_command)),
                file=stream,
                flush=True,
            )

        sample()
        with subprocess.Popen(
            [
                "node",
                "--experimental-strip-types",
                str(script),
                args.origin,
                args.inputs,
                str(browser_file),
                *args.fixtures,
            ]
        ) as browser:
            try:
                while browser.poll() is None:
                    sample()
                    time.sleep(0.5)
            finally:
                if browser.poll() is None:
                    browser.terminate()
                browser.wait()
        sample()
    if not browser_file.exists() or not browser_file.stat().st_size:
        raise RuntimeError("ブラウザーから試行記録を取得できない")
    run = json.loads(browser_file.read_text())
    if not run["session_id"]:
        raise RuntimeError("セッションを開始できない")
    events = session_events(groups, since, run["session_id"])
    final = fixture_snapshot(args.calls_url)
    offset = len(initial["calls"])
    calls = (
        final["calls"][offset:]
        if final["instance_id"] == initial["instance_id"]
        and final["calls"][:offset] == initial["calls"]
        else None
    )
    samples = [
        json.loads(line)
        for line in (output / "resources.jsonl").read_text().splitlines()
    ]
    joined = join_turns(run, events, Path(args.database), samples, calls)
    (output / "comparison.json").write_text(
        json.dumps(
            {
                "trial_id": run["trial_id"],
                "session_id": run["session_id"],
                "resources": "resources.jsonl",
                "browser": "browser.json",
                "turns": joined,
                "events": events,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    if browser.returncode or any(not all(t["observed"].values()) for t in joined):
        raise RuntimeError("必須観測に欠測がある。comparison.jsonを確認すること")


if __name__ == "__main__":
    main()
