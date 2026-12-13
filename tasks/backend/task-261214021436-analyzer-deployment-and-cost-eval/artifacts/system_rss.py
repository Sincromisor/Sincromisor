"""専用プロジェクトの稼働中サービスを照合し、ホストの同じRSS基準で集計する。"""

import json
import os
import subprocess
from pathlib import Path
from time import sleep

from measure import snapshot
from placement import OUT

PROJECT = "cost261214"
ONESHOT = {
    "s3-credential-initializer",
    "service-initializer",
    "llama-model-initializer",
    "s3-bootstrap",
}


def docker(*args: str) -> str:
    return subprocess.check_output(["docker", *args], text=True).strip()


def processes() -> dict[str, list[int]]:
    expected = docker(
        "compose",
        "-p",
        PROJECT,
        "--env-file",
        "examples/compose.env",
        "-f",
        "compose.yml",
        "-f",
        str(Path(__file__).with_name("isolate.yml")),
        "--profile",
        "full",
        "--profile",
        "chat",
        "config",
        "--services",
    )
    containers = docker(
        "ps",
        "--filter",
        f"label=com.docker.compose.project={PROJECT}",
        "--format",
        '{{.ID}} {{.Label "com.docker.compose.service"}} {{.Status}}',
    )
    result = {}
    for line in containers.splitlines():
        cid, service, status = line.split(" ", 2)
        if service != "consul-s3-registrar" and "(healthy)" not in status:
            raise RuntimeError(f"{service} の準備未完了")
        rows = docker("top", cid, "-eo", "pid,etimes,comm").splitlines()[1:]
        result[service] = [
            int(pid)
            for pid, age, command in (r.split(maxsplit=2) for r in rows)
            if int(age) >= 5 and command != "sleep"
        ]
    if set(result) != set(expected.splitlines()) - ONESHOT or not all(result.values()):
        raise RuntimeError("常駐サービスの不足または過剰")
    return result


def main() -> None:
    os.umask(0o077)
    pids = processes()
    samples = []
    for _ in range(3):
        samples.append({k: snapshot(v)[1] for k, v in pids.items()})
        sleep(1)
    (OUT / "system.json").write_text(json.dumps({"pids": pids, "samples": samples}))


if __name__ == "__main__":
    main()
