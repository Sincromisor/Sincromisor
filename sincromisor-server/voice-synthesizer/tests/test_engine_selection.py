"""起動時の選択と、接続をまたぐ合成プロセスの所有権を確認する。"""

import asyncio
from pathlib import Path
from threading import Event
from unittest.mock import Mock

import msgpack
import pytest
import uvicorn
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import ValidationError
from test_blocking_work import request_pack
from test_local_worker import worker
from voice_synthesizer.local_engine import ChibiOptions, IrodoriOptions, LocalEngine
from voice_synthesizer.local_worker import WorkerError
from voice_synthesizer.models import VoiceSynthesizerProcessArgument
from voice_synthesizer.stream_delivery import deliver_stream
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceSynthesizerWorker
from websockets.asyncio.client import connect


def settings(monkeypatch, name):
    monkeypatch.setenv("SINCRO_SYNTHESIZER_ENGINE", name)
    monkeypatch.setattr(
        "sys.argv", ["test", "--public-bind-host", "test", "--cache-policy", "off"]
    )
    return VoiceSynthesizerProcessArgument.argparse()


def test_selected_options(monkeypatch):
    monkeypatch.setenv("SINCRO_IRODORI_THREADS", "0")
    monkeypatch.setenv("SINCRO_SYNTHESIZER_QUERY_SOURCE", "unused")
    assert isinstance(settings(monkeypatch, "chibi").local_options, ChibiOptions)
    for name in ("irodori", "unknown"):
        with pytest.raises(ValidationError):
            settings(monkeypatch, name)


@pytest.mark.parametrize(
    ("name", "options"), [("irodori", IrodoriOptions), ("chibi", ChibiOptions)]
)
def test_shared_local_synthesis(monkeypatch, name, options):
    monkeypatch.syspath_prepend(str(Path(__file__).parents[1]))
    from VoiceSynthesizerProcess import VoiceSynthesizerProcess

    referrer, reporter = Mock(), Mock()
    child = worker()
    engine = LocalEngine(name, child, None)
    monkeypatch.setattr(options, "engine", lambda _: engine)
    app = VoiceSynthesizerProcess(settings(monkeypatch, name)).create_app(
        referrer, VoiceSynthesizerWorker, Mock(), reporter
    )
    path = "/api/v1/VoiceSynthesizer/"

    async def run():
        # 本番と同じ切断通知を受けるため、実際にループバックで接続する。
        server = uvicorn.Server(
            uvicorn.Config(
                app, host="127.0.0.1", port=0, log_level="warning", log_config=None
            )
        )
        task = asyncio.create_task(server.serve())
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    if task.done():
                        await task
                    await asyncio.sleep(0.01)
                reporter.start.assert_called_once()
                status = next(
                    r.endpoint
                    for r in app.routes
                    if isinstance(r, APIRoute) and r.path == path + "statuses"
                )
                assert (await status()).status_code == 200
                port = server.servers[0].sockets[0].getsockname()[1]
                url = f"ws://127.0.0.1:{port}{path}synthesize"
                async with connect(url, proxy=None) as active:
                    async with connect(url, proxy=None) as other:
                        await other.send(request_pack())
                        assert msgpack.unpackb(await other.recv())["pcm"]
                        assert msgpack.unpackb(await other.recv())["final"]
                    assert child.ready
                    await active.send(request_pack())
                    first = msgpack.unpackb(await active.recv())
                    assert first["mora_queue"] == []
                    assert first["pcm"]
                    assert msgpack.unpackb(await active.recv())["final"]
                with pytest.raises(WorkerError):
                    next(child.synthesize("exit", Event()))
                assert (await status()).status_code == 503
        finally:
            server.should_exit = True
            await task

    asyncio.run(run())
    assert not child.ready
    referrer.get_random_worker.assert_not_called()


def test_no_registration_before_ready(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).parents[1]))
    from VoiceSynthesizerProcess import VoiceSynthesizerProcess

    child, reporter = Mock(), Mock()
    child.start.side_effect = WorkerError("startup")
    monkeypatch.setattr(
        ChibiOptions, "engine", lambda _: LocalEngine("chibi", child, None)
    )
    app = VoiceSynthesizerProcess(settings(monkeypatch, "chibi")).create_app(
        Mock(), VoiceSynthesizerWorker, Mock(), reporter
    )
    with pytest.raises(WorkerError), TestClient(app):
        pytest.fail("unexpected startup")
    reporter.start.assert_not_called()
    child.close.assert_called_once()


def test_disconnect_during_close():
    """正常終端と同時に切断しても、後始末を待ってから取消を伝える。"""

    async def run():
        entered, release = Event(), Event()

        class Empty:
            def __iter__(self):
                return self

            def __next__(self):
                raise StopIteration

            def close(self):
                entered.set()
                assert release.wait(3)

        task = asyncio.create_task(
            deliver_stream(Mock(), Empty(), StreamContext(1, Event(), {}))
        )
        assert await asyncio.to_thread(entered.wait, 3)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
