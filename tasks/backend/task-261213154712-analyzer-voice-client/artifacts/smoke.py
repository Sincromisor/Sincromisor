"""固定の探索結果と空の保存先で実解析・実合成・解析停止を再現する。"""

import io
import logging
import os
import subprocess
import sys
import time
import wave
from contextlib import closing, contextmanager
from threading import Event
from unittest.mock import Mock

import requests
from sincro_models import VoiceSynthesizerRequest
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager

PORT = 18081
URL = f"http://127.0.0.1:{PORT}/api/v1/JapaneseAnalyzer/statuses"


@contextmanager
def service(engine_port):
    args = [
        sys.executable,
        "sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py",
        "--port",
        str(PORT),
        "--voicevox-port",
        str(engine_port),
        "--analyzer-mode",
        "mecari",
        "--mecari-worker",
        "work.agents/mecari-build/mecari_worker",
        "--mecari-model",
        "work.agents/mecari-models/mecari_prons_pitch.bin",
    ]
    env = {k: v for k, v in os.environ.items() if not k.startswith("SINCRO_")}
    with subprocess.Popen(args, env=env, stdout=subprocess.DEVNULL) as process:
        try:
            deadline = time.monotonic() + 45
            while process.poll() is None and time.monotonic() < deadline:
                time.sleep(0.1)
                try:
                    response = requests.get(URL, timeout=2)
                except requests.ConnectionError:
                    continue
                if response.ok and response.json()["ready"]:
                    break
            else:
                raise RuntimeError("Analyzer did not start")
            yield
        finally:
            process.terminate()
            process.wait(timeout=10)


def check(manager, expected):
    request = VoiceSynthesizerRequest(
        speech_id=1,
        message="明日、14:30に会えますか？",
        style_id=0,
        audio_format="audio/wav",
    )
    context = StreamContext(1, Event(), {})
    chunks = list(manager.stream_voice(request, context))
    samples = sum(len(c.pcm) // 2 for c in chunks)
    timing = round(sum(m.length for m in chunks[0].mora_queue) * 48000)
    assert chunks[-1].final
    assert samples == chunks[-1].sample_offset == timing
    assert chunks[0].message == request.message
    if expected == "direct":
        assert context.analysis is None
    elif expected == "fallback":
        assert context.analysis is not None
        assert context.analysis.fallback
        assert context.analysis.actual is None
    else:
        assert context.analysis is not None
        assert context.analysis.actual is not None
        assert context.analysis.actual.mode == "mecari"
        assert context.analysis.fallback is False
    result = manager.get_voice(request)
    assert result.message == request.message
    with wave.open(io.BytesIO(result.voice), "rb") as audio:
        frames = audio.getnframes()
        assert audio.getframerate() == 24000
        assert frames > 0
        assert len(audio.readframes(frames)) == frames * 2
    assert manager.cache_writer.submit.call_count == int(expected != "fallback")
    assert manager.cache_writer.submit_generated.call_count == int(
        expected != "fallback"
    )
    logging.getLogger(__name__).info(
        "%s samples=%d timing=%d frames=%d", expected, samples, timing, frames
    )
    manager.cache_writer.reset_mock()


def client(port, referrer=None):
    manager = VoiceCacheManager(
        "127.0.0.1",
        port,
        "unused",
        1,
        "unused",
        1,
        "test",
        "test",
        cache_writer=Mock(),
        analyzer_referrer=referrer,
    )
    manager.load_cached_voice = Mock(return_value=None)
    return manager


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    port = int(sys.argv[1])
    discovery = Mock()
    discovery.get_random_worker.return_value = Mock(
        service_address="127.0.0.1", service_port=PORT
    )
    with closing(client(port, discovery)) as manager:
        with service(port):
            check(manager, "mecari")
        check(manager, "fallback")
    with closing(client(port)) as manager:
        check(manager, "direct")
