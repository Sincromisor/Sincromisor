"""常駐する音声合成プロセスを接続間で共用し、標準入出力の所有権を要求単位で移す。"""

import base64
import binascii
import json
import os
import selectors
import subprocess
from collections.abc import Generator, Sequence
from threading import Event, Lock
from time import monotonic
from typing import IO

from pydantic import BaseModel, ConfigDict, ValidationError

# 48kHz・16ビットの最大1秒のPCMをBase64化した128,000バイトと制御情報。
_LINE_LIMIT = 132_096


class WorkerError(RuntimeError):
    """子の出力や要求本文を診断へ流さず、失敗した段階だけを通知する。"""


class _Model(BaseModel):
    model_config = ConfigDict(strict=True)
    sample_rate: int
    voices: list[str]


class _Reply(BaseModel):
    """共通プロトコルで使用する項目だけを厳密に読み、時間計測などの拡張は無視する。"""

    model_config = ConfigDict(strict=True)
    type: str
    protocol: int | None = None
    model: _Model | None = None
    id: str | None = None
    seq: int | None = None
    pcm: str | None = None
    samples: int | None = None
    stop: str | None = None


class LocalWorker:
    """一つの子を直列に使う。ブロッキング操作は配信側の読取りスレッドで実行する。"""

    def __init__(
        self,
        command: Sequence[str],
        voice: str,
        *,
        timeout: float = 30,
        startup: float = 90,
    ) -> None:
        """モデル準備と1要求の処理に別の期限を設定する。"""
        self.command = tuple(command)
        self.voice = voice
        self.timeout = timeout
        self.startup = startup
        self._slot = Lock()
        self._closed = Event()
        self._child: subprocess.Popen[bytes] | None = None
        self._pending = bytearray()
        self._serial = 0

    @property
    def ready(self) -> bool:
        """初期化完了後も、子の異常終了を状態確認に反映する。"""
        child = self._child
        return not self._closed.is_set() and child is not None and child.poll() is None

    def _check(self, cancelled: Event, deadline: float) -> None:
        if self._closed.is_set() or cancelled.is_set():
            raise InterruptedError("Synthesis cancelled")
        if monotonic() >= deadline:
            raise WorkerError("Worker timeout")

    def _wait(
        self, stream: IO[bytes], event: int, cancelled: Event, deadline: float
    ) -> None:
        """停止要求を確認しながら、読取り・書込みとも同じ期限で打ち切る。"""
        with selectors.DefaultSelector() as selector:
            selector.register(stream, event)
            while True:
                self._check(cancelled, deadline)
                if selector.select(0.05):
                    return

    def _read(
        self, child: subprocess.Popen[bytes], cancelled: Event, deadline: float
    ) -> _Reply:
        """次行を先読みしても保持し、改行のない過大出力や途中EOFは拒否する。"""
        stream = child.stdout
        if stream is None:
            raise WorkerError("Missing stdout")
        while True:
            self._check(cancelled, deadline)
            end = self._pending.find(b"\n")
            if end > _LINE_LIMIT or (end < 0 and len(self._pending) > _LINE_LIMIT):
                raise WorkerError("Oversized reply")
            if end >= 0:
                line = self._pending[:end]
                del self._pending[: end + 1]
                try:
                    return _Reply.model_validate_json(line)
                except ValidationError:
                    raise WorkerError("Invalid reply") from None
            self._wait(stream, selectors.EVENT_READ, cancelled, deadline)
            data = os.read(stream.fileno(), 65536)
            if not data:
                raise WorkerError("Unexpected EOF")
            self._pending.extend(data)

    def _write(
        self,
        child: subprocess.Popen[bytes],
        payload: bytes,
        cancelled: Event,
        deadline: float,
    ) -> None:
        stream = child.stdin
        if stream is None:
            raise WorkerError("Missing stdin")
        pending = memoryview(payload)
        while pending:
            self._wait(stream, selectors.EVENT_WRITE, cancelled, deadline)
            size = os.write(stream.fileno(), pending)
            pending = pending[size:]

    def _start(self, cancelled: Event) -> subprocess.Popen[bytes]:
        """起動応答を検証できた子だけを公開する。異常終了済みの子は再利用しない。"""
        if self.ready and self._child is not None:
            return self._child
        self._discard()
        deadline = monotonic() + self.startup
        self._check(cancelled, deadline)
        child = subprocess.Popen(
            self.command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
        )
        try:
            if child.stdin is None or child.stdout is None:
                raise WorkerError("Missing worker pipes")
            os.set_blocking(child.stdin.fileno(), False)
            os.set_blocking(child.stdout.fileno(), False)
            reply = self._read(child, cancelled, deadline)
            if (
                reply.type != "ready"
                or reply.protocol != 4
                or not reply.model
                or reply.model.sample_rate != 48000
                or self.voice not in reply.model.voices
            ):
                raise WorkerError("Invalid startup")
        except BaseException:
            self._reap(child)
            self._pending.clear()
            raise
        self._child = child
        return child

    def start(self) -> None:
        """サービスの受付前にモデルを読み込む。"""
        with self._slot:
            self._start(Event())

    def synthesize(
        self, text: str, cancelled: Event, *, seed: int | None = None
    ) -> Generator[bytes]:
        """接続ごとの要求番号を子へ渡さず、全接続で一意な番号を割り当てる。"""
        deadline = monotonic() + self.timeout
        while not self._slot.acquire(timeout=0.05):
            self._check(cancelled, deadline)
        try:
            self._check(cancelled, deadline)
            yield from self._run(text, cancelled, seed)
        finally:
            self._slot.release()

    def _run(self, text: str, cancelled: Event, seed: int | None) -> Generator[bytes]:
        """受付済みの要求だけが子の入出力と異常時の回収を所有する。"""
        try:
            child = self._start(cancelled)
            self._serial += 1
            key = str(self._serial)
            body = {"type": "synthesize", "id": key, "text": text, "voice": self.voice}
            if seed is not None:
                body["seed"] = seed
            deadline = monotonic() + self.timeout
            self._write(
                child,
                json.dumps(body, ensure_ascii=False).encode() + b"\n",
                cancelled,
                deadline,
            )
            yield from self._chunks(child, key, cancelled, deadline)
        except BaseException:
            # GeneratorExit、取消、期限切れも含め、未読応答が残り得る子を次の要求から隔離する。
            self._discard()
            raise

    def _chunks(
        self,
        child: subprocess.Popen[bytes],
        key: str,
        cancelled: Event,
        deadline: float,
    ) -> Generator[bytes]:
        """完了通知と総標本数が一致した場合だけ正常なEOFにする。"""
        seq = samples = 0
        while True:
            reply = self._read(child, cancelled, deadline)
            if reply.id != key:
                raise WorkerError("Unexpected request ID")
            if (
                reply.type == "end"
                and reply.stop == "complete"
                and samples
                and reply.samples == samples
            ):
                return
            if reply.type != "chunk" or reply.seq != seq or not reply.pcm:
                raise WorkerError("Invalid synthesis response")
            try:
                pcm = base64.b64decode(reply.pcm, validate=True)
            except ValueError, binascii.Error:
                raise WorkerError("Invalid PCM") from None
            if not pcm or len(pcm) % 2 or len(pcm) > 96000:
                raise WorkerError("Invalid PCM size")
            samples += len(pcm) // 2
            seq += 1
            yield pcm

    @staticmethod
    def _reap(child: subprocess.Popen[bytes]) -> None:
        """通常終了を短く待ち、無応答の子も回収してからパイプを解放する。"""
        if child.stdin:
            child.stdin.close()
        try:
            child.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=2)
        finally:
            if child.stdout:
                child.stdout.close()

    def _discard(self) -> None:
        child, self._child = self._child, None
        self._pending.clear()
        if child is not None:
            self._reap(child)

    def close(self) -> None:
        """新規受付を止め、配信側が実行中の反復を閉じた後に子を回収する。"""
        self._closed.set()
        if not self._slot.acquire(timeout=self.timeout):
            raise WorkerError("Worker still in use")
        try:
            self._discard()
        finally:
            self._slot.release()
