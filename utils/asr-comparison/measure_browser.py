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

from browser_trial_analysis import overlap_evidence, serial_reference, trial_failures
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
        group = systemd if systemd.exists() else root / "docker" / cid
        if not (group / "cpu.stat").is_file():
            raise ValueError("同一ホストのcgroupを確認できないサービスがある")
        selected[name] = (cid, group)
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
    args = _parse_args()
    os.umask(0o077)
    output = Path(args.output)
    output.mkdir(mode=0o700, exist_ok=False)
    conditions = json.loads(args.conditions.read_text())
    if not all(
        k in conditions
        for k in (
            "instructions",
            "history",
            "tools",
            "generation",
            "cache",
            "initialization",
            "model",
        )
    ):
        raise ValueError(
            "指示・履歴・ツール・生成・キャッシュ・初期化・モデルの比較条件が必要"
        )
    # 出力先は呼出元の申告でなく、実際に渡すブラウザー設定を比較条件にする。
    conditions["audio_output"] = "fake" if args.fake_audio_output else "system"
    conditions["overlap_trigger"] = "phrase" if args.overlap_on_phrase else "audio"
    (output / "conditions.json").write_text(
        json.dumps(conditions, ensure_ascii=False, indent=2)
    )
    groups = service_groups(args.project)
    initial = fixture_snapshot(args.calls_url)
    since = datetime.now(UTC).isoformat()
    browser_file, exit_code = _capture_browser(args, groups, output)
    if not browser_file.exists() or not browser_file.stat().st_size:
        raise RuntimeError("ブラウザーから試行記録を取得できない")
    run = json.loads(browser_file.read_text())
    if not run["session_id"]:
        raise RuntimeError("セッションを開始できない")
    if (
        run.get("clock_host_id")
        != Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    ):
        raise ValueError("ブラウザー制御と資源観測は同じホストの単調時計を必要とする")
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
    overlap = overlap_evidence(run, events, samples)
    paired = None
    reference_error = None
    if args.overlap:
        try:
            paired = serial_reference(args.serial_reference, run, conditions)
        except (ValueError, KeyError, OSError) as error:
            # 対照が無効でも、この試行の取得済み原本を必ず保存する。
            reference_error = str(error)
    (output / "comparison.json").write_text(
        json.dumps(
            {
                "trial_id": run["trial_id"],
                "session_id": run["session_id"],
                "resources": "resources.jsonl",
                "browser": "browser.json",
                "conditions": conditions,
                "browser_exit_code": exit_code,
                "failure_categories": trial_failures(joined, events),
                "overlap": overlap,
                "serial_reference": paired,
                "serial_reference_error": reference_error,
                "turns": joined,
                "events": events,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    if (
        exit_code
        or trial_failures(joined, events)
        or any(not all(t["observed"].values()) for t in joined)
        or (
            args.overlap
            and (
                not paired
                or not overlap
                or not overlap["previous_playback_continued"]
                or not overlap["recognition_during_previous_playback"]
                or overlap["synthesis_recognition_observed_overlap_ms"] is None
                or overlap["synthesis_recognition_observed_overlap_ms"] <= 0
                or not overlap["receive_continuity"]
            )
        )
    ):
        raise RuntimeError("必須観測に欠測がある。comparison.jsonを確認すること")


def _parse_args() -> argparse.Namespace:
    """必須の条件記録と、重複試行の直列対照を開始前に要求する。"""
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("project", "origin", "inputs", "output", "database"):
        parser.add_argument("--" + option, required=True)
    parser.add_argument("--calls-url", required=True)
    parser.add_argument("--conditions", required=True, type=Path)
    parser.add_argument("--overlap", action="store_true")
    parser.add_argument("--fake-audio-output", action="store_true")
    parser.add_argument("--overlap-on-phrase", action="store_true")
    parser.add_argument("--serial-reference", type=Path)
    parser.add_argument("--gpu-command", default=shutil.which("nvidia-smi"))
    parser.add_argument("fixtures", nargs="*", default=["name", "recall"])
    args = parser.parse_args()
    if args.overlap and not args.serial_reference:
        parser.error("重複試行には同条件の --serial-reference が必要")
    return args


def _capture_browser(
    args: argparse.Namespace, groups: dict[str, tuple[str, Path]], output: Path
) -> tuple[Path, int]:
    """ブラウザーの寿命に合わせて資源を採取し、失敗時もプロセスを回収する。"""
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
                *(["--overlap"] if args.overlap else []),
                *(["--fake-audio-output"] if args.fake_audio_output else []),
                *(["--overlap-on-phrase"] if args.overlap_on_phrase else []),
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
    return browser_file, browser.returncode


if __name__ == "__main__":
    main()
