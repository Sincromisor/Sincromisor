"""500 msごとに到着するPCMを一発話ずつ送り、認識時間だけを積算する。"""

import time
from collections.abc import Callable, Iterator


def updates(source: bytes, decode: Callable[[bytes, bool], str]) -> Iterator[dict]:
    """処理が遅れたら到着済みの差分をまとめる。終端は最後の実標本の到着予定時刻。"""
    start = time.monotonic()
    end = 0
    processing = 0.0
    previous = ""
    while end < len(source):
        deadline = min(end + 16000, len(source)) / 32000
        time.sleep(max(0, start + deadline - time.monotonic()))
        begin = time.monotonic()
        available = begin - start
        received = end
        end = (
            len(source)
            if available >= len(source) / 32000
            else int(available * 2) * 16000
        )
        final = end == len(source)
        text = decode(source[received:end], final)
        done = time.monotonic()
        processing += done - begin
        if text != previous or final:
            yield {
                "samples": end // 2,
                "seconds": done - start,
                "processing_seconds": processing,
                "final": final,
                "text": text,
            }
        previous = text
