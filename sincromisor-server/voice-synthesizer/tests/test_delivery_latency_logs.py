"""先頭区間の送信完了を生成・キャッシュ取得元と終了結果に結び付ける。"""

import asyncio
import io
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from botocore.exceptions import ClientError
from botocore.response import StreamingBody
from sincro_models import VoiceSynthesizerChunk
from starlette.websockets import WebSocketDisconnect
from test_blocking_work import request_pack
from test_cache_promotion import cache_result
from voice_synthesizer.VoiceSynthesizer import VoiceSynthesizerWorker


@pytest.mark.parametrize("source", ["generated", "redis", "s3"])
@pytest.mark.parametrize(
    "outcome",
    ["success", "early_failure", "early_cancel", "late_failure", "late_cancel"],
)
def test_delivery_latency(monkeypatch, caplog, source, outcome):
    monkeypatch.setenv("SINCRO_LOG_SYNTHESIS_ENABLED", "false")
    caplog.set_level("INFO")
    # 実キャッシュ探索と逐次WAV復号を通し、外部I/Oだけを代役にする。
    cached = cache_result()
    pack = cached.to_msgpack()
    redis = Mock(get=Mock(return_value=pack if source == "redis" else None))
    s3 = Mock()
    if source == "s3":
        s3.get_object.return_value = {
            "Body": StreamingBody(io.BytesIO(pack), len(pack))
        }
    else:
        s3.get_object.side_effect = ClientError(
            {"Error": {"Code": "NoSuchKey"}}, "GetObject"
        )

    def generated(*_args):
        yield cached.query, b"\1\0" * 4800
        yield cached.query, b"\1\0" * 100

    module = import_module("voice_synthesizer.VoiceSynthesizer.VoiceCacheManager")
    monkeypatch.setattr(module, "Redis", Mock(return_value=redis))
    monkeypatch.setattr(module.boto3, "client", Mock(return_value=s3))
    engine = Mock(generate_pcm=Mock(side_effect=generated))
    monkeypatch.setattr(module, "VoiceSynthesizer", Mock(return_value=engine))
    worker = VoiceSynthesizerWorker(
        "unused",
        1,
        3,
        "unused",
        1,
        "unused",
        1,
        "fixture",
        "fixture",
        cache_writer=Mock(),
    )
    packs = [request_pack()]
    sent = []

    done = asyncio.Event()

    async def receive():
        if not packs:
            await done.wait()
            raise WebSocketDisconnect(1000)
        return packs.pop()

    async def send(pack):
        if outcome != "success" and len(sent) == int(outcome.startswith("late")):
            if outcome.endswith("cancel"):
                raise asyncio.CancelledError
            raise ConnectionError("private error")
        sent.append(pack)
        if VoiceSynthesizerChunk.from_msgpack(pack).final:
            done.set()

    expected = (
        WebSocketDisconnect
        if outcome == "success"
        else (asyncio.CancelledError if outcome.endswith("cancel") else ConnectionError)
    )
    try:
        with pytest.raises(expected):
            asyncio.run(
                worker.communicate(
                    SimpleNamespace(receive_bytes=receive, send_bytes=send)
                )
            )
    finally:
        worker.close()
    assert engine.generate_pcm.call_count == int(source == "generated")

    events = [r.msg for r in caplog.records if isinstance(r.msg, dict)]
    delivery = next(e for e in events if e["event"] == "synthesis_delivery")
    processing = [e for e in events if e["event"] == "synthesis_processing"][-1]
    for event in (delivery, processing):
        assert event["cache"] == source
        assert "text" not in event
        if outcome.startswith("early"):
            assert event["ttfa_ms"] is None
        else:
            assert event["ttfa_ms"] >= 0
    assert delivery["ttfa_ms"] == processing["ttfa_ms"]
    assert not any(
        e["event"] in {"synthesis_request", "synthesis_result"} for e in events
    )

    assert "テスト用音声" not in str(events)
    assert "private error" not in str(events)
