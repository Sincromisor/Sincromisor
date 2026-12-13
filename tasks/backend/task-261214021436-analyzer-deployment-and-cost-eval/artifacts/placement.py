"""検証専用の解析先。同居時だけ解析パッケージを合成側へ読み込む。"""

import os
import signal
import subprocess
import sys
from collections.abc import Generator
from contextlib import closing, contextmanager
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from typing import TYPE_CHECKING
from unittest.mock import Mock

import requests
from sincro_models import VoiceSynthesizerRequest, VoiceVoxQuery
from voice_synthesizer.analysis_cache import AnalysisCache, AnalyzerVersion
from voice_synthesizer.analyzer_client import AnalyzerClient, check_cancelled
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager

if TYPE_CHECKING:
    from japanese_analyzer import QueryAnalyzer

OUT = Path("work/private-artifacts") / Path(__file__).resolve().parents[1].name
WORKER = Path("work.agents/mecari-build/mecari_worker")
MODEL = Path("work.agents/mecari-models/mecari_prons_pitch.bin")
CSV = Path("sincromisor-server/speech-recognizer-nemo/tests/fixtures/proper_nouns.csv")
PORT = 18082
STATUS = "http://127.0.0.1:18081/api/v1/JapaneseAnalyzer/statuses"
MODES = ("direct", "http-standard", "http-mecari", "local-mecari", "local-standard")


class LocalClient(AnalyzerClient):
    """接続ごとの版と保存判定を維持し、HTTP部分だけを差し替える。"""

    def __init__(self, backend: QueryAnalyzer) -> None:
        self.backend = backend
        status = backend.status()
        if not status.ready or not status.analyzer_version:
            raise RuntimeError("解析器の準備未完了")
        self.version = AnalyzerVersion(status.analyzer_mode, status.analyzer_version)

    def prepare(self, cancelled: Event, ids: dict[str, object]) -> AnalysisCache:
        check_cancelled(cancelled)
        return AnalysisCache(self.version)

    def query(
        self,
        request: VoiceSynthesizerRequest,
        analysis: AnalysisCache,
        ids: dict[str, object],
    ) -> VoiceVoxQuery:
        result = self.backend.analyze(request.message, request.style_id)
        analysis.actual = AnalyzerVersion(result.analyzer_mode, result.analyzer_version)
        analysis.fallback = result.fallback
        return result.query


def _local(mode: str) -> QueryAnalyzer:
    from japanese_analyzer import (
        MecariQueryAnalyzer,
        ReadingDictionary,
        VoiceVoxEndpoint,
        VoiceVoxQueryClient,
        VoiceVoxStandardAnalyzer,
    )
    from japanese_analyzer.mecari.assets import MECARI_MODEL_RELEASE, sha256_file
    from japanese_analyzer.mecari.runtime import MecariRuntime

    dictionary = ReadingDictionary.load_from_csv(CSV)
    endpoint = VoiceVoxEndpoint("127.0.0.1", PORT)
    client = VoiceVoxQueryClient(lambda: endpoint)
    if mode == "local-standard":
        return VoiceVoxStandardAnalyzer(client, dictionary=dictionary)
    return MecariQueryAnalyzer(
        runtime=MecariRuntime(WORKER, MODEL),
        client=client,
        model_version=MECARI_MODEL_RELEASE,
        model_digest=sha256_file(MODEL),
        dictionary=dictionary,
    )


def children(pid: int) -> list[int]:
    return [
        int(child)
        for f in Path(f"/proc/{pid}/task").glob("*/children")
        for child in f.read_text().split()
    ]


@contextmanager
def service(
    mode: str, folder: Path
) -> Generator[tuple[QueryAnalyzer | None, int | None]]:
    if mode == "direct":
        yield None, None
        return
    if mode.startswith("local"):
        from japanese_analyzer import MecariQueryAnalyzer

        with closing(_local(mode)) as backend:
            if isinstance(backend, MecariQueryAnalyzer):
                backend.start()
            yield backend, None
        return
    args = [
        sys.executable,
        "sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py",
        "--host",
        "127.0.0.1",
        "--port",
        "18081",
        "--voicevox-port",
        str(PORT),
        "--analyzer-mode",
        "voicevox" if mode.endswith("standard") else "mecari",
        "--normalization-rules",
        "True",
        "--mecari-worker",
        str(WORKER),
        "--mecari-model",
        str(MODEL),
        "--proper-noun-dictionary",
        str(CSV),
    ]
    env = {k: v for k, v in os.environ.items() if not k.startswith("SINCRO_")}
    with (
        (folder / "service.log").open("w") as log,
        subprocess.Popen(args, env=env, stdout=log, stderr=log) as proc,
    ):
        try:
            deadline = monotonic() + 45
            while monotonic() < deadline and proc.poll() is None:
                sleep(0.02)
                try:
                    status = requests.get(STATUS, timeout=2)
                except requests.ConnectionError:
                    continue
                if status.ok and status.json()["ready"]:
                    break
            else:
                raise RuntimeError("解析サービス起動失敗")
            yield None, proc.pid
        finally:
            proc.send_signal(signal.SIGINT)
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                raise


def connection(mode: str, backend: QueryAnalyzer | None) -> VoiceCacheManager:
    discovery = Mock()
    discovery.get_random_worker.return_value = Mock(
        service_address="127.0.0.1", service_port=18081
    )
    manager = VoiceCacheManager(
        "127.0.0.1",
        PORT,
        "unused",
        1,
        "unused",
        1,
        "fixture",
        "fixture",
        cache_writer=Mock(),
        analyzer_referrer=discovery if mode.startswith("http") else None,
    )
    if backend is not None:
        manager.analyzer = manager.vsynth.analyzer = LocalClient(backend)
    manager.load_cached_voice = Mock(return_value=None)
    manager.save_generated_voice = Mock()
    return manager
