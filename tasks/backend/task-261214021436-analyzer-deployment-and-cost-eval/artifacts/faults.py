"""測定専用プロセスだけに一度故障を入れ、同じ文の読みと保存条件を比較する。"""

import json
import os
import signal
import tempfile
from collections.abc import Generator
from contextlib import closing, contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Barrier, Event, Thread, Timer
from unittest.mock import patch

from measure import trial
from placement import OUT, WORKER, children, connection, service
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager


@contextmanager
def http_fault(manager: VoiceCacheManager, fault: str) -> Generator[None]:
    done = Event()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers["Content-Length"]))
            if fault == "timeout":
                done.wait(40)
            else:
                self.send_error(503)

    if manager.analyzer is None:
        raise RuntimeError("HTTP接続が必要")
    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        server.timeout = 5
        thread = Thread(target=server.handle_request)
        thread.start()
        try:
            # 通常の状態取得後、1回のPOSTだけを障害応答用のサーバーへ向ける。
            with patch.object(
                manager.analyzer, "_url", f"http://127.0.0.1:{server.server_port}"
            ):
                yield
        finally:
            done.set()
            thread.join()


def worker(parent: int) -> int:
    candidates = [
        pid for pid in children(parent) if Path(f"/proc/{pid}/exe").samefile(WORKER)
    ]
    if len(candidates) != 1:
        raise RuntimeError("測定用ワーカーを特定できない")
    return candidates[0]


@contextmanager
def crash(pid: int) -> Generator[None]:
    # 送信時には生存し、応答待ちの途中でパイプが切れるようにする。
    with closing(os.fdopen(os.pidfd_open(pid), "rb")) as handle:
        signal.pidfd_send_signal(handle.fileno(), signal.SIGSTOP)
        timer = Timer(
            0.05, signal.pidfd_send_signal, args=(handle.fileno(), signal.SIGKILL)
        )
        timer.start()
        try:
            yield
        finally:
            timer.join()


def exercise(mode: str, fault: str, folder: Path) -> list[dict]:
    with (
        service(mode, folder) as (backend, http),
        closing(connection(mode, backend)) as manager,
    ):
        gate = Barrier(1)
        trial(manager, 1, 2, gate)
        pid = worker(http or os.getpid())
        rows = [trial(manager, 2, 2, gate)]
        with crash(pid) if fault == "crash" else http_fault(manager, fault):
            rows.append(trial(manager, 3, 2, gate))
        rows.append(trial(manager, 4, 2, gate))
        with closing(connection(mode, backend)) as new:
            rows.append(trial(new, 5, 2, gate))
        if (worker(http or os.getpid()) != pid) != (fault == "crash"):
            raise RuntimeError("再起動の有無が不一致")
        return rows


def verify(rows: list[dict], fault: str) -> None:
    normal = (False, [1, 1], "mecari")
    direct = (True, [0, 0], "direct")
    expected = (
        [normal, (True, [1, 0], "voicevox"), normal, normal]
        if fault == "crash"
        else [normal, (True, [1, 0], "direct"), direct, normal]
    )
    for row, state in zip(rows, expected, strict=True):
        if (row["fallback"], row["cache"], row["mode"]) != state:
            raise RuntimeError("代替・保存条件不一致")
        if (row["digest"] == rows[0]["digest"]) != (state == normal):
            raise RuntimeError("クエリ復帰条件不一致")


if __name__ == "__main__":
    os.umask(0o077)
    dest = Path(tempfile.mkdtemp(dir=OUT, prefix="faults-"))
    for mode, fault in [
        ("http-mecari", "503"),
        ("http-mecari", "crash"),
        ("local-mecari", "crash"),
        ("http-mecari", "timeout"),
    ]:
        folder = dest / f"{mode}-{fault}"
        folder.mkdir()
        rows = exercise(mode, fault, folder)
        (folder / "data.json").write_text(json.dumps(rows))
        verify(rows, fault)
