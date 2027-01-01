"""固定モデルを共有し、TinyASRの発話状態とネイティブ資源を管理する。"""

from collections.abc import Callable
from pathlib import Path
from threading import Lock
from typing import Annotated
from weakref import finalize

import numpy as np
from pydantic import BeforeValidator

from .tinyasr_assets import verify_assets
from .tinyasr_events import TinyASRHypothesis
from .tinyasr_library import TinyASRLibrary

DEFAULT_MODEL_DIRECTORY = Path("/opt/sincromisor/models/tinyasr")
DEFAULT_THREADS = 1
DEFAULT_BEAM_SIZE = 1
_MAX_UINT32 = (1 << 32) - 1


def _positive_uint32(value: object) -> int:
    if isinstance(value, str) and value.isascii() and value.isdecimal():
        value = int(value)
    if (
        isinstance(value, int)
        and not isinstance(value, bool)
        and 1 <= value <= _MAX_UINT32
    ):
        return value
    raise ValueError("TinyASR threads and beam size must be positive uint32 values")


# CLI・環境変数は文字列から受ける。C APIが取る符号なし32ビット整数へ厳密に変換する。
TinyASRPositiveInt = Annotated[int, BeforeValidator(_positive_uint32)]


class TinyASRModel:
    """C APIの共有モデルを所有する。

    セッションの生存中はモデルを解放できない。セッション数は生成と解放を
    跨いでロックで保護し、終了時には共有モデルの内部スレッドも回収する。
    """

    def __init__(
        self,
        directory: Path,
        *,
        threads: int = DEFAULT_THREADS,
        beam: int = DEFAULT_BEAM_SIZE,
    ) -> None:
        threads = _positive_uint32(threads)
        beam = _positive_uint32(beam)
        verify_assets(directory)
        self._native = TinyASRLibrary(directory)
        self._beam = beam
        self._lock = Lock()
        self._session_count = 0
        self._handle = self._native.load(directory, threads)
        # 明示的なcloseに加え、共有モデルの所有者が破棄された場合も解放する。
        self._finalizer = finalize(self, self._native.free_model, self._handle)

    def new_session(self) -> TinyASRSession:
        """確定済み接頭辞も音声も持たない新規の発話状態を作る。"""
        with self._lock:
            if not self._finalizer.alive:
                raise RuntimeError("TinyASR model is closed")
            handle = self._native.new_session(self._handle, self._beam)
            self._session_count += 1
            return TinyASRSession(self._native, handle, self._release_session)

    def close(self) -> None:
        """セッションを回収済みの場合だけ共有モデルを解放する。"""
        with self._lock:
            if self._session_count:
                raise RuntimeError("TinyASR model still owns active sessions")
            self._finalizer()

    def _release_session(self, handle: int) -> None:
        with self._lock:
            self._native.free_session(handle)
            self._session_count -= 1


class TinyASRSession:
    """一発話分の認識状態を所有し、追加PCMから全文仮説を返す。

    C APIのセッションはスレッド安全でないため、呼び出しと解放を同じ
    ロックで直列化する。解放コールバックは共有モデルへの参照も保持する。
    """

    def __init__(
        self, native: TinyASRLibrary, handle: int, release: Callable[[int], None]
    ) -> None:
        self._native = native
        self._handle = handle
        self._lock = Lock()
        self._hypothesis = TinyASRHypothesis()
        self._finished = False
        self._finalizer = finalize(self, release, handle)

    def decode(self, pcm: bytes, *, final: bool) -> str:
        """16 kHzの差分s16le PCMを投入し、外側からの確定指定に従って末尾を処理する。"""
        with self._lock:
            if not self._finalizer.alive or self._finished:
                raise RuntimeError("TinyASR session is closed or finished")
            try:
                if pcm:
                    # C APIへ貸す音声は連続したfloat32の[-1, 1]の標本列。
                    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32)
                    audio /= np.float32(32768)
                    self._hypothesis.update(self._native.push(self._handle, audio))
                if final:
                    self._hypothesis.update(self._native.finish(self._handle))
                    self._finished = True
                    self._finalizer()
                return self._hypothesis.text()
            except BaseException:
                # 不完全なイベントを保持した状態で再投入できないよう、失敗時も解放する。
                self._finalizer()
                raise

    def close(self) -> None:
        """使用中の推論を待って発話状態を解放する。繰り返し呼び出せる。"""
        with self._lock:
            self._finalizer()
            self._hypothesis = TinyASRHypothesis()
