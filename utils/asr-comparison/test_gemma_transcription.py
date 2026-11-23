"""長尺の末尾、原稿の混入、空文と欠測の扱いが変わると比較が崩れるため検査する。"""

import base64
import io
import wave

from asr_score import score
from gemma_transcription import PROMPT, RATE, request_body


def test_full_audio_only() -> None:
    # 30秒境界直後の最後の標本まで同じ要求に含め、テキストは共通指示に限定する。
    pcm = bytes(30 * RATE * 2) + b"\x12\x34"
    body = request_body(pcm)
    assert "tools" not in body
    (message,) = body["messages"]
    assert message["role"] == "user"
    instruction, first, last = message["content"]
    assert instruction == {"type": "text", "text": PROMPT}
    for part, expected in ((first, pcm[:-2]), (last, pcm[-2:])):
        assert part["type"] == "input_audio"
        data = base64.b64decode(part["input_audio"]["data"])
        with wave.open(io.BytesIO(data)) as wav:
            assert wav.readframes(wav.getnframes()) == expected


def test_error_counts() -> None:
    assert score("Ａ、Ｂ。", "A B")["cer"] == 0
    assert score("はい。", "")["deletions"] == 2
    assert score("虹色", "緑色")["substitutions"] == 1
    assert score("はい", "はいはい")["insertions"] == 2
