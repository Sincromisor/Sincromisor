"""TinyASR API v10のC ABIを明示し、Pythonが借用ポインターを保持しないようにする。"""

import ctypes
import os
import sys
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

API_VERSION = 10


class TinyASRLibrary:
    """ネイティブ関数の引数と返却形式を宣言する。モデル・セッションの所有は呼出側が担う。"""

    def __init__(self, directory: Path) -> None:
        suffix = "dylib" if sys.platform == "darwin" else "so"
        library = ctypes.CDLL(str(directory / f"libtinyasr.{suffix}"))
        self._library = library
        library.tinyasr_version.argtypes = []
        library.tinyasr_version.restype = ctypes.c_uint32
        if library.tinyasr_version() != API_VERSION:
            raise RuntimeError("Incompatible TinyASR library version")
        self._declare_functions()

    def _declare_functions(self) -> None:
        library = self._library
        library.tinyasr_load_file.argtypes = [
            ctypes.c_char_p,
            ctypes.c_char_p,
            ctypes.POINTER(ctypes.c_char),
            ctypes.c_size_t,
        ]
        library.tinyasr_load_file.restype = ctypes.c_void_p
        library.tinyasr_set_threads.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        library.tinyasr_set_threads.restype = None
        library.tinyasr_free.argtypes = [ctypes.c_void_p]
        library.tinyasr_free.restype = None
        library.tinyasr_session_new.argtypes = [
            ctypes.c_void_p,
            ctypes.c_char_p,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_char),
            ctypes.c_size_t,
        ]
        library.tinyasr_session_new.restype = ctypes.c_void_p
        library.tinyasr_session_push.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_size_t,
        ]
        library.tinyasr_session_push.restype = ctypes.c_char_p
        library.tinyasr_session_finish.argtypes = [ctypes.c_void_p]
        library.tinyasr_session_finish.restype = ctypes.c_char_p
        library.tinyasr_session_free.argtypes = [ctypes.c_void_p]
        library.tinyasr_session_free.restype = None

    def load(self, directory: Path, threads: int) -> int:
        """ディスクからモデルを読み込み、初回推論前に共有スレッド数を設定する。"""
        error = ctypes.create_string_buffer(512)
        handle = self._library.tinyasr_load_file(
            os.fsencode(directory / "ja.tzf"),
            os.fsencode(directory / "silero_vad.onnx"),
            error,
            len(error),
        )
        if not isinstance(handle, int) or not handle:
            raise RuntimeError(
                f"TinyASR model load failed: {error.value.decode(errors='replace')}"
            )
        self._library.tinyasr_set_threads(handle, threads)
        return handle

    def free_model(self, handle: int) -> None:
        """全セッションの解放後に共有モデルとその内部スレッドを終了する。"""
        self._library.tinyasr_free(handle)

    def new_session(self, model: int, beam: int) -> int:
        """日本語固定・省CPUモードの発話状態を生成する。"""
        error = ctypes.create_string_buffer(512)
        handle = self._library.tinyasr_session_new(
            model, b"ja", None, beam, 1, error, len(error)
        )
        if not isinstance(handle, int) or not handle:
            raise RuntimeError(
                f"TinyASR session creation failed: {error.value.decode(errors='replace')}"
            )
        return handle

    def push(self, session: int, pcm: NDArray[np.float32]) -> bytes:
        """連続したfloat32標本を同期的に貸し、次回呼出前にJSONのコピーを得る。"""
        result = self._library.tinyasr_session_push(session, pcm.ctypes.data, pcm.size)
        if not isinstance(result, bytes):
            raise RuntimeError("TinyASR audio push failed")
        return result

    def finish(self, session: int) -> bytes:
        """末尾の標本を確定し、最後のイベント列を取得する。"""
        result = self._library.tinyasr_session_finish(session)
        if not isinstance(result, bytes):
            raise RuntimeError("TinyASR session finish failed")
        return result

    def free_session(self, session: int) -> None:
        """実行中の呼び出しが終了したセッションを解放する。"""
        self._library.tinyasr_session_free(session)
