"""常駐C++20ワーカーを介してMecariモデルを再利用実行し、障害・境界入力を隔離する。"""

import argparse
import base64
import json
import logging
import math
import os
import re
import selectors
import subprocess
import sys
import threading
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from time import monotonic
from typing import Self

from pydantic import BaseModel, ConfigDict, ValidationError

from .assets import MECARI_MODEL_BIN_SHA256, MECARI_MODEL_RELEASE, verify_model_file
from .models import MecariAnalysisResult, MecariToken

# 常駐ワーカー起動・1要求あたりの待機上限（秒）。
DEFAULT_STARTUP_TIMEOUT_SECONDS = 30.0
DEFAULT_REQUEST_TIMEOUT_SECONDS = 10.0
# 長大入力や極端な連続英数字による発音長(uint16_t)超過・メモリ肥大を入口で防ぐ上限。
DEFAULT_MAX_INPUT_UTF8_BYTES = 16_384
DEFAULT_MAX_LATIN_RUN_CHARS = 1_024
# 1応答JSON本文（改行を除く）の上限サイズ（4 MiB）。
DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024

_LATIN_RUN_PATTERN = re.compile(r"[A-Za-z0-9_]+")
_READ_CHUNK_BYTES = 65_536
_KNOWN_ERROR_CODES = frozenset(
    {"model_load_failed", "invalid_input", "analysis_failed", "invalid_protocol"}
)
_KNOWN_MODEL_IDENTIFIERS = frozenset({"MJLL"})


class MecariError(Exception):
    """Mecari実行系の基底例外。入力本文や発音内容を含めない。"""


class MecariModelLoadError(MecariError):
    """モデルファイル欠損・SHA-256不一致・FlatBuffer破損・ワーカー起動失敗を表す例外。"""


class MecariUnanalyzableError(MecariError):
    """空文字・不正UTF-8・NUL・上限超過・Mecari解析拒否など、入力側の解析不能を表す例外。"""


class MecariWorkerError(MecariError):
    """常駐ワーカーのクラッシュ、時間切れ、プロトコル不整合、終了済み利用を表す例外。"""


@dataclass(frozen=True, slots=True)
class MecariRuntimeConfig:
    """MecariRuntimeの実行上限とモデル検証設定をまとめる設定オブジェクト。"""

    model_version: str = MECARI_MODEL_RELEASE
    verify_model_sha256: bool = True
    expected_model_sha256: str = MECARI_MODEL_BIN_SHA256
    startup_timeout: float = DEFAULT_STARTUP_TIMEOUT_SECONDS
    request_timeout: float = DEFAULT_REQUEST_TIMEOUT_SECONDS
    max_input_utf8_bytes: int = DEFAULT_MAX_INPUT_UTF8_BYTES
    max_latin_run_chars: int = DEFAULT_MAX_LATIN_RUN_CHARS
    max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES
    auto_restart: bool = True

    def validate(self) -> None:
        """起動前にタイムアウトとサイズ上限の妥当性を検証する。"""
        if (
            not math.isfinite(self.startup_timeout)
            or self.startup_timeout <= 0
            or not math.isfinite(self.request_timeout)
            or self.request_timeout <= 0
        ):
            raise ValueError("Timeouts must be positive finite numbers.")
        if self.max_input_utf8_bytes <= 0 or self.max_latin_run_chars <= 0:
            raise ValueError("Input limits must be positive integers.")
        if self.max_response_bytes <= 0:
            raise ValueError("max_response_bytes must be a positive integer.")


class _WorkerStartupEvent(BaseModel):
    model_config = ConfigDict(extra="ignore", hide_input_in_errors=True)

    event: str
    model_identifier: str | None = None
    pron_type: str | None = None
    code: str | None = None


class _WorkerResponsePayload(BaseModel):
    model_config = ConfigDict(extra="ignore", hide_input_in_errors=True)

    id: int
    ok: bool
    code: str | None = None
    normalized_text: str | None = None
    trailing_whitespace: str | None = None
    tokens: list[MecariToken] | None = None


def _sanitize_code(code: str | None) -> str:
    """ワーカーから返ったエラーコードを既知の固定語彙だけへ丸める。"""
    if code in _KNOWN_ERROR_CODES:
        return code
    return "unknown"


def _write_all_nonblocking(fd: int, payload: bytes, deadline: float) -> None:
    """非ブロッキングパイプへ全バイトを期限付きで書き切る。詰まり時は時間切れで打ち切る。"""
    view = memoryview(payload)
    written = 0
    with selectors.DefaultSelector() as selector:
        selector.register(fd, selectors.EVENT_WRITE)
        while written < len(payload):
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise MecariWorkerError("Mecari worker write timed out.")
            if not selector.select(timeout=remaining):
                raise MecariWorkerError("Mecari worker write timed out.")
            try:
                count = os.write(fd, view[written:])
            except BlockingIOError:
                continue
            except OSError as error:
                raise MecariWorkerError(
                    "Failed to write request to Mecari worker."
                ) from error
            if count <= 0:
                raise MecariWorkerError("Mecari worker closed stdin unexpectedly.")
            written += count


def _read_single_frame(
    fd: int,
    deadline: float,
    max_response_bytes: int,
) -> bytes:
    """1要求1応答プロトコルに従い、単一行のJSON本文だけを期限・上限付きで読み取る。

    改行自体はmax_response_bytesに含めず、改行後に予期しない余剰バイトが到着した場合は
    プロトコル不整合として拒否する。
    """
    buffer = bytearray()
    max_buffered = max_response_bytes + 1
    with selectors.DefaultSelector() as selector:
        selector.register(fd, selectors.EVENT_READ)
        while True:
            newline_idx = buffer.find(b"\n")
            if newline_idx != -1:
                if newline_idx > max_response_bytes:
                    raise MecariWorkerError(
                        "Mecari worker response exceeded size limit."
                    )
                if newline_idx + 1 != len(buffer):
                    raise MecariWorkerError(
                        "Mecari worker sent unexpected trailing data."
                    )
                return bytes(buffer[:newline_idx])
            if len(buffer) > max_response_bytes:
                raise MecariWorkerError("Mecari worker response exceeded size limit.")

            remaining = deadline - monotonic()
            if remaining <= 0:
                raise MecariWorkerError("Mecari worker timed out.")
            if not selector.select(timeout=remaining):
                raise MecariWorkerError("Mecari worker timed out.")

            try:
                chunk = os.read(
                    fd, min(_READ_CHUNK_BYTES, max_buffered - len(buffer) + 1)
                )
            except BlockingIOError:
                continue
            except OSError as error:
                raise MecariWorkerError(
                    "Failed to read response from Mecari worker."
                ) from error
            if not chunk:
                raise MecariWorkerError("Mecari worker exited unexpectedly.")
            buffer.extend(chunk)


class MecariRuntime:
    """MecariのC++20常駐ワーカーを所有し、モデル再利用・排他制御・異常終了隔離を担う。

    全要求は単一常駐ワーカーの標準入出力パイプを使うため、`self._io_lock` で送受信・応答検証・
    異常回収を1トランザクションとして直列化し、複数スレッドの同時呼出しでも混線させない。
    死活確認用の `is_ready` / `worker_pid` は別の軽量ロック `self._status_lock` で参照できるため、
    解析実行中でもヘルスチェックが待機ロックに巻き込まれない。
    ワーカーが異常終了や時間切れを起こした場合は子プロセスを回収して `MecariWorkerError` を返し、
    `auto_restart=True` なら次回の `analyze()` または明示的な `start()` で再起動する。
    """

    def __init__(
        self,
        worker_binary: Path,
        model_path: Path,
        *,
        model_version: str = MECARI_MODEL_RELEASE,
        verify_model_sha256: bool = True,
        expected_model_sha256: str = MECARI_MODEL_BIN_SHA256,
        startup_timeout: float = DEFAULT_STARTUP_TIMEOUT_SECONDS,
        request_timeout: float = DEFAULT_REQUEST_TIMEOUT_SECONDS,
        max_input_utf8_bytes: int = DEFAULT_MAX_INPUT_UTF8_BYTES,
        max_latin_run_chars: int = DEFAULT_MAX_LATIN_RUN_CHARS,
        max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
        auto_restart: bool = True,
    ) -> None:
        """実行ファイル・モデルパスと安全上限を検証して保持する。実際の起動はstart()で行う。"""
        config = MecariRuntimeConfig(
            model_version=model_version,
            verify_model_sha256=verify_model_sha256,
            expected_model_sha256=expected_model_sha256,
            startup_timeout=startup_timeout,
            request_timeout=request_timeout,
            max_input_utf8_bytes=max_input_utf8_bytes,
            max_latin_run_chars=max_latin_run_chars,
            max_response_bytes=max_response_bytes,
            auto_restart=auto_restart,
        )
        config.validate()
        self._worker_binary = Path(worker_binary)
        self._model_path = Path(model_path)
        self._config = config

        self._logger = logging.getLogger("sincro.MecariRuntime")
        self._io_lock = threading.Lock()
        self._status_lock = threading.Lock()
        self._process: subprocess.Popen[bytes] | None = None
        self._stderr_thread: threading.Thread | None = None
        self._request_seq = 0
        self._has_started = False
        self._closed = False
        self._ready = False

    def __enter__(self) -> Self:
        self.start()
        return self

    def __exit__(self, *_exc_info: object) -> None:
        self.close()

    def _set_status(
        self, *, ready: bool, process: subprocess.Popen[bytes] | None
    ) -> None:
        """解析I/Oロックと独立して死活状態を更新する。"""
        with self._status_lock:
            self._ready = ready
            self._process = process

    @property
    def is_ready(self) -> bool:
        """常駐ワーカーがモデル読込みを完了し稼働中か返す（解析ロックを待たない）。"""
        with self._status_lock:
            proc = self._process
            return (
                not self._closed
                and self._ready
                and proc is not None
                and proc.poll() is None
            )

    @property
    def worker_pid(self) -> int | None:
        """稼働中の常駐ワーカーのPIDを返す。未起動または終了時はNone。"""
        with self._status_lock:
            proc = self._process
            if proc is not None and proc.poll() is None:
                return proc.pid
            return None

    def start(self) -> None:
        """モデル検証のうえ常駐ワーカーを起動し、準備完了通知まで待機する。

        Raises:
            MecariModelLoadError: バイナリ・モデル不在、SHA-256不一致、ロード失敗、起動時間切れ。
            MecariWorkerError: close()後にstart()を呼んだ場合。
        """
        with self._io_lock:
            if self._closed:
                raise MecariWorkerError("MecariRuntime is already closed.")
            proc = self._process
            if proc is not None and proc.poll() is None and self._ready:
                return
            self._start_locked()

    def _start_locked(self) -> None:
        """I/Oロック保持下でモデル検証と常駐ワーカーの起動・ハンドシェイクを行う。"""
        self._terminate_process_locked(graceful=False)
        if not self._worker_binary.is_file():
            raise MecariModelLoadError("Mecari worker binary not found.")
        if not os.access(self._worker_binary, os.X_OK):
            raise MecariModelLoadError("Mecari worker binary is not executable.")
        if not self._model_path.is_file():
            raise MecariModelLoadError("Mecari model file not found.")
        if self._config.verify_model_sha256:
            try:
                verify_model_file(
                    self._model_path,
                    expected_sha256=self._config.expected_model_sha256,
                )
            except (FileNotFoundError, ValueError, OSError) as error:
                raise MecariModelLoadError(
                    "Mecari model integrity verification failed."
                ) from error

        try:
            proc = subprocess.Popen(
                [str(self._worker_binary), "--model", str(self._model_path)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                bufsize=0,
            )
        except OSError as error:
            raise MecariModelLoadError("Failed to spawn Mecari worker.") from error

        self._set_status(ready=False, process=proc)
        try:
            if proc.stdin is None or proc.stdout is None:
                raise MecariModelLoadError("Mecari worker stdio pipes are unavailable.")
            os.set_blocking(proc.stdin.fileno(), False)
            os.set_blocking(proc.stdout.fileno(), False)
            self._start_stderr_drain_locked(proc)
            startup_deadline = monotonic() + self._config.startup_timeout
            raw_line = _read_single_frame(
                proc.stdout.fileno(),
                startup_deadline,
                self._config.max_response_bytes,
            )
        except MecariModelLoadError:
            self._terminate_process_locked(graceful=False)
            raise
        except (MecariWorkerError, OSError, RuntimeError) as error:
            self._terminate_process_locked(graceful=False)
            raise MecariModelLoadError(
                "Mecari worker failed before becoming ready."
            ) from error

        try:
            event = _WorkerStartupEvent.model_validate_json(raw_line)
        except ValidationError:
            self._terminate_process_locked(graceful=False)
            raise MecariModelLoadError(
                "Mecari worker returned invalid startup handshake."
            ) from None

        if event.event != "ready" or event.pron_type != "prons":
            self._terminate_process_locked(graceful=False)
            safe_code = _sanitize_code(event.code)
            raise MecariModelLoadError(f"Mecari model load failed (code={safe_code}).")

        model_id = (
            event.model_identifier
            if event.model_identifier in _KNOWN_MODEL_IDENTIFIERS
            else "unknown"
        )
        self._has_started = True
        self._set_status(ready=True, process=proc)
        self._logger.info(
            {
                "event": "mecari_worker_ready",
                "model_version": self._config.model_version,
                "model_identifier": model_id,
                "pron_type": event.pron_type,
            }
        )

    def _start_stderr_drain_locked(self, proc: subprocess.Popen[bytes]) -> None:
        """子プロセスのstderrパイプ詰まりを防ぐため、バックグラウンドで破棄読取りする。"""
        stderr = proc.stderr
        if stderr is None:
            return

        def _drain() -> None:
            try:
                while stderr.read(_READ_CHUNK_BYTES):
                    pass
            except OSError:
                return

        thread = threading.Thread(
            target=_drain, name="mecari-stderr-drain", daemon=True
        )
        thread.start()
        self._stderr_thread = thread

    def _validate_input(self, text: str) -> bytes:
        """境界入力をC++ワーカーへ送る前に検証し、安全なUTF-8バイト列を返す。"""
        if not isinstance(text, str):
            raise MecariUnanalyzableError("Input text must be a string.")
        if not text.strip():
            raise MecariUnanalyzableError(
                "Input text must not be empty or whitespace-only."
            )
        if "\x00" in text:
            raise MecariUnanalyzableError("Input text must not contain NUL bytes.")
        try:
            encoded = text.encode("utf-8")
        except UnicodeEncodeError as error:
            raise MecariUnanalyzableError("Input text must be valid UTF-8.") from error
        if len(encoded) > self._config.max_input_utf8_bytes:
            raise MecariUnanalyzableError(
                "Input text exceeds maximum UTF-8 byte length."
            )
        # 全角英数字（ＮＦＫＣ正規化後にASCII連続となる列）も含めて極端な連続列を入口で拒否する。
        nfkc_text = unicodedata.normalize("NFKC", text)
        for match in _LATIN_RUN_PATTERN.finditer(nfkc_text):
            if (match.end() - match.start()) > self._config.max_latin_run_chars:
                raise MecariUnanalyzableError(
                    "Input text contains an excessively long ASCII token."
                )
        return encoded

    def analyze(self, text: str) -> MecariAnalysisResult:
        """準備済みモデルを再利用して1文を解析し、トークン・発音・アクセント・休止を返す。

        複数スレッドからの同時呼出しは内部I/Oロックで直列化され、送受信から応答検証・
        障害時の回収までを同一トランザクションで完結させる。

        Raises:
            MecariUnanalyzableError: 空文字・不正UTF-8・NUL・上限超過・Mecari解析拒否の場合。
            MecariModelLoadError: 自動起動・再起動時のモデル読込みに失敗した場合。
            MecariWorkerError: ワーカー異常終了・時間切れ・プロトコル不整合・close済みの場合。
        """
        encoded = self._validate_input(text)
        b64_payload = base64.b64encode(encoded).decode("ascii")

        with self._io_lock:
            if self._closed:
                raise MecariWorkerError("MecariRuntime is closed.")
            proc = self._process
            if proc is None or proc.poll() is not None or not self._ready:
                if self._has_started and not self._config.auto_restart:
                    self._terminate_process_locked(graceful=False)
                    raise MecariWorkerError("Mecari worker is not running.")
                self._start_locked()
                proc = self._process

            if proc is None or proc.stdin is None or proc.stdout is None:
                raise MecariWorkerError("Mecari worker stdio pipes are unavailable.")

            self._request_seq += 1
            request_id = self._request_seq
            frame = f"{request_id}\t{b64_payload}\n".encode("ascii")
            deadline = monotonic() + self._config.request_timeout

            try:
                _write_all_nonblocking(proc.stdin.fileno(), frame, deadline)
                raw_line = _read_single_frame(
                    proc.stdout.fileno(),
                    deadline,
                    self._config.max_response_bytes,
                )
            except (OSError, MecariWorkerError) as error:
                self._logger.error(
                    {
                        "event": "mecari_worker_failure",
                        "reason": type(error).__name__,
                        "text_length": len(text),
                    }
                )
                self._terminate_process_locked(graceful=False)
                if isinstance(error, MecariWorkerError):
                    raise
                raise MecariWorkerError(
                    "Failed to communicate with Mecari worker."
                ) from error

            # 応答検証と異常時回収も同一ロック内で完了させ、後続が再起動したワーカーを誤終了しない。
            try:
                response = _WorkerResponsePayload.model_validate_json(raw_line)
            except ValidationError:
                self._terminate_process_locked(graceful=False)
                raise MecariWorkerError(
                    "Mecari worker returned invalid JSON response."
                ) from None

            if response.id != request_id:
                self._terminate_process_locked(graceful=False)
                raise MecariWorkerError("Mecari worker response ID mismatch.")

            if not response.ok:
                safe_code = _sanitize_code(response.code)
                if safe_code in ("invalid_input", "analysis_failed"):
                    raise MecariUnanalyzableError(
                        f"Mecari could not analyze input (code={safe_code})."
                    )
                self._terminate_process_locked(graceful=False)
                raise MecariWorkerError(
                    f"Mecari worker protocol error (code={safe_code})."
                )

            if (
                response.normalized_text is None
                or response.trailing_whitespace is None
                or response.tokens is None
            ):
                self._terminate_process_locked(graceful=False)
                raise MecariWorkerError(
                    "Mecari worker omitted required response fields."
                )

            return MecariAnalysisResult(
                input_text=text,
                normalized_text=response.normalized_text,
                trailing_whitespace=response.trailing_whitespace,
                tokens=response.tokens,
                model_version=self._config.model_version,
            )

    def _terminate_process_locked(self, *, graceful: bool) -> None:
        """所有する子プロセスと標準入出力ハンドルを確実に終了・回収する。

        graceful=False（通信失敗・時間切れ・起動失敗時）は詰まり得るstdinへ `quit\\n` を
        書かず、直ちにパイプを閉じてSIGTERM/SIGKILLで有限時間内に回収する。
        """
        proc = self._process
        self._set_status(ready=False, process=None)
        if proc is None:
            return

        if proc.stdin is not None and not proc.stdin.closed:
            if graceful and proc.poll() is None:
                try:
                    _write_all_nonblocking(
                        proc.stdin.fileno(), b"quit\n", monotonic() + 0.5
                    )
                except (MecariWorkerError, OSError) as error:
                    self._logger.warning(
                        {
                            "event": "mecari_worker_cleanup_warning",
                            "stage": "send_quit",
                            "exception_type": type(error).__name__,
                        }
                    )
            try:
                proc.stdin.close()
            except OSError as error:
                self._logger.warning(
                    {
                        "event": "mecari_worker_cleanup_warning",
                        "stage": "close_stdin",
                        "exception_type": type(error).__name__,
                    }
                )

        if proc.poll() is None:
            if graceful:
                try:
                    proc.wait(timeout=1.0)
                except subprocess.TimeoutExpired:
                    pass
            if proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=2.0)
                except subprocess.TimeoutExpired, OSError:
                    try:
                        proc.kill()
                        proc.wait(timeout=2.0)
                    except (subprocess.TimeoutExpired, OSError) as error:
                        self._logger.warning(
                            {
                                "event": "mecari_worker_cleanup_warning",
                                "stage": "kill_worker",
                                "exception_type": type(error).__name__,
                            }
                        )

        for stage_name, stream in (
            ("close_stdout", proc.stdout),
            ("close_stderr", proc.stderr),
        ):
            if stream is not None and not stream.closed:
                try:
                    stream.close()
                except OSError as error:
                    self._logger.warning(
                        {
                            "event": "mecari_worker_cleanup_warning",
                            "stage": stage_name,
                            "exception_type": type(error).__name__,
                        }
                    )

        stderr_thread = self._stderr_thread
        self._stderr_thread = None
        if stderr_thread is not None and stderr_thread.is_alive():
            stderr_thread.join(timeout=1.0)

    def close(self) -> None:
        """常駐ワーカーを終了し、以降の解析要求を拒否する。"""
        with self._status_lock:
            self._closed = True
            self._ready = False
        with self._io_lock:
            self._terminate_process_locked(graceful=True)


def main() -> None:
    """HTTPサービスとは独立して単体でMecari解析を実行するCLI入口。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--worker", type=Path, required=True, help="mecari_workerバイナリ"
    )
    parser.add_argument(
        "--model", type=Path, required=True, help="mecari_prons_pitch.bin"
    )
    parser.add_argument(
        "--skip-sha256",
        action="store_true",
        help="モデルのSHA-256検証を省略する（試験用）",
    )
    parser.add_argument("texts", nargs="+", help="解析する日本語テキスト")
    args = parser.parse_args()

    with MecariRuntime(
        worker_binary=args.worker,
        model_path=args.model,
        verify_model_sha256=not args.skip_sha256,
    ) as runtime:
        outputs = [runtime.analyze(text).model_dump(mode="json") for text in args.texts]
    sys.stdout.write(json.dumps(outputs, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
