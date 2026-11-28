"""待機・実行中の取消、CPU状態、確定結果の保存責務を確認する。"""

import asyncio
import gc
import weakref

import numpy as np
import pytest
from aiohttp import web
from http_fixture import VALID_USAGE, endpoint
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognition_storage import RecognitionStorage
from sincro_recognizer.recognizer_execution import RecognizerExecution
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor
from speech_recognizer_gemma.execution import GemmaExecution, GemmaResources
from speech_recognizer_gemma.transcription import GemmaTranscriber


class PartialSession:
    """音声を保存せず、接続ごとの累積標本と終了を観測するCPU代役。"""

    def __init__(self) -> None:
        self.samples = 0
        self.closed = False

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, None]:
        assert not self.closed
        self.samples = request.voice.size
        return SpeechRecognizerResult(
            session_id=request.session_id,
            speech_id=request.speech_id,
            sequence_id=request.sequence_id,
            start_at=request.start_at,
            confirmed=False,
            result=[("", None)],
        ), None

    def close(self) -> None:
        self.closed = True
        self.samples = 0


class PartialModel:
    def new_session(self) -> PartialSession:
        return PartialSession()


class RecordingStorage(RecognitionStorage):
    """受理前の待機と、受理した保存の所有コピーを観測する。"""

    def __init__(self) -> None:
        self.records: list[tuple[SpeechExtractorResult, SpeechRecognizerResult]] = []
        self.entered = asyncio.Event()
        self.accept = asyncio.Event()
        self.accept.set()
        self.cancellations = 0

    async def submit(
        self,
        request: SpeechExtractorResult,
        result: SpeechRecognizerResult,
        trace: dict[str, object] | None,
    ) -> None:
        self.entered.set()
        try:
            await self.accept.wait()
        except asyncio.CancelledError:
            self.cancelled(request)
            raise
        self.records.append(
            (request.model_copy(deep=True), result.model_copy(deep=True))
        )

    def cancelled(self, request: SpeechExtractorResult) -> None:
        self.cancellations += 1


def request(*, final: bool = True, samples: int = 160) -> SpeechExtractorResult:
    return SpeechExtractorResult(
        session_id="gemma-test",
        speech_id=1,
        sequence_id=7,
        start_at=0,
        confirmed=final,
        voice=np.zeros(samples, dtype="<i2"),
    )


async def transcript(_request: web.Request) -> web.StreamResponse:
    return web.json_response(
        {
            "usage": VALID_USAGE,
            "choices": [
                {"message": {"content": "Gemmaの確定文"}, "finish_reason": "stop"}
            ],
        }
    )


def test_partial_state_resets_and_only_gemma_final_is_saved() -> None:
    async def check() -> None:
        cpu = RecognizerExecution(PartialModel)
        storage = RecordingStorage()
        try:
            async with endpoint(transcript) as (client, origin):
                execution = GemmaExecution(
                    GemmaResources(
                        cpu,
                        GemmaTranscriber(client, origin),
                        RecognizerPostProcessor(ProperNounDictionary.empty()),
                        storage,
                    )
                )
                first, second = execution.new_session(), execution.new_session()
                result = await execution.recognize(first, request(final=False))
                assert result.result == [("", None)]
                assert first.partial is not None
                partial = first.partial
                await execution.recognize(second, request(final=False, samples=320))
                assert first.partial is not second.partial
                output = await execution.recognize(first, request(samples=480))
                assert output.result == [("Gemmaの確定文", None)]
                assert output.confirmed
                assert output.sequence_id == 7
                assert first.partial is None
                assert partial.closed
                assert len(storage.records) == 1
                assert storage.records[0][0].voice.size == 480
                await execution.recognize(first, request(final=False, samples=80))
                assert first.partial is not partial
                first.close()
                second.close()
        finally:
            cpu.close()

    asyncio.run(check())


def test_http_queue_cancel_and_disconnect_release_capacity() -> None:
    async def check() -> None:
        started, disconnected, release = (
            asyncio.Event(),
            asyncio.Event(),
            asyncio.Event(),
        )
        calls = 0

        async def handler(req: web.Request) -> web.StreamResponse:
            nonlocal calls
            calls += 1
            if calls == 1:
                await req.read()
                started.set()
                while not release.is_set():
                    if req.transport is None or req.transport.is_closing():
                        disconnected.set()
                        break
                    await asyncio.sleep(0.01)
            return await transcript(req)

        cpu = RecognizerExecution(PartialModel)
        storage = RecordingStorage()
        try:
            async with endpoint(handler) as (client, origin):
                execution = GemmaExecution(
                    GemmaResources(
                        cpu,
                        GemmaTranscriber(client, origin),
                        RecognizerPostProcessor(ProperNounDictionary.empty()),
                        storage,
                    ),
                    max_pending=2,
                )
                first = asyncio.create_task(
                    execution.recognize(execution.new_session(), request())
                )
                await asyncio.wait_for(started.wait(), 1)
                queued = asyncio.create_task(
                    execution.recognize(execution.new_session(), request())
                )
                await asyncio.sleep(0)
                with pytest.raises(RuntimeError, match="capacity exceeded"):
                    await execution.recognize(execution.new_session(), request())
                queued.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await queued
                assert execution.pending == 1
                assert calls == 1
                first.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await first
                await asyncio.wait_for(disconnected.wait(), 1)
                assert execution.pending == 0
                assert storage.records == []
                final = await execution.recognize(execution.new_session(), request())
                assert final.confirmed
                assert calls == 2
                assert len(storage.records) == 1
        finally:
            release.set()
            cpu.close()

    asyncio.run(check())


def test_cancel_before_storage_acceptance_does_not_save() -> None:
    async def check() -> None:
        cpu = RecognizerExecution(PartialModel)
        storage = RecordingStorage()
        storage.accept.clear()
        try:
            async with endpoint(transcript) as (client, origin):
                execution = GemmaExecution(
                    GemmaResources(
                        cpu,
                        GemmaTranscriber(client, origin),
                        RecognizerPostProcessor(ProperNounDictionary.empty()),
                        storage,
                    )
                )
                value = request()
                reference = weakref.ref(value.voice)
                task = asyncio.create_task(
                    execution.recognize(execution.new_session(), value)
                )
                del value
                await asyncio.wait_for(storage.entered.wait(), 1)
                assert execution.pending == 0
                task.cancel()
                with pytest.raises(asyncio.CancelledError) as cancelled:
                    await task
                gc.collect()
                assert cancelled.value is not None
                assert reference() is None
                assert storage.records == []
                assert storage.cancellations == 1
        finally:
            cpu.close()

    asyncio.run(check())


def test_retained_failure_releases_borrowed_pcm() -> None:
    async def check() -> None:
        async def failure(_request: web.Request) -> web.StreamResponse:
            return web.json_response({"error": "invalid context"}, status=400)

        cpu = RecognizerExecution(PartialModel)
        storage = RecordingStorage()
        try:
            async with endpoint(failure) as (client, origin):
                execution = GemmaExecution(
                    GemmaResources(
                        cpu,
                        GemmaTranscriber(client, origin),
                        RecognizerPostProcessor(ProperNounDictionary.empty()),
                        storage,
                    )
                )
                value = request()
                reference = weakref.ref(value.voice)
                with pytest.raises(RuntimeError) as failed:
                    await execution.recognize(execution.new_session(), value)
                del value
                gc.collect()
                assert failed.value is not None
                assert reference() is None
                assert storage.records == []
                assert execution.pending == 0
        finally:
            cpu.close()

    asyncio.run(check())


def test_http_lock_timeout_releases_pcm_and_capacity() -> None:
    async def check() -> None:
        cpu = RecognizerExecution(PartialModel)
        storage = RecordingStorage()
        calls = 0

        async def handler(req: web.Request) -> web.StreamResponse:
            nonlocal calls
            calls += 1
            return await transcript(req)

        try:
            async with endpoint(handler) as (client, origin):
                execution = GemmaExecution(
                    GemmaResources(
                        cpu,
                        GemmaTranscriber(client, origin),
                        RecognizerPostProcessor(ProperNounDictionary.empty()),
                        storage,
                    ),
                    max_pending=1,
                    timeout_seconds=0.05,
                )
                await execution.http_lock.acquire()
                value = request()
                reference = weakref.ref(value.voice)
                with pytest.raises(TimeoutError) as failed:
                    await execution.recognize(execution.new_session(), value)
                del value
                gc.collect()
                assert failed.value is not None
                assert reference() is None
                assert execution.pending == 0
                assert calls == 0
                assert storage.records == []
                execution.http_lock.release()
                result = await execution.recognize(execution.new_session(), request())
                assert result.confirmed
                assert calls == 1
        finally:
            cpu.close()

    asyncio.run(check())


def test_running_http_timeout_closes_request_without_saving() -> None:
    async def check() -> None:
        disconnected = asyncio.Event()
        calls = 0

        async def handler(req: web.Request) -> web.StreamResponse:
            nonlocal calls
            calls += 1
            if calls == 1:
                await req.read()
                while req.transport is not None and not req.transport.is_closing():
                    await asyncio.sleep(0.005)
                disconnected.set()
            return await transcript(req)

        cpu = RecognizerExecution(PartialModel)
        storage = RecordingStorage()
        try:
            async with endpoint(handler) as (client, origin):
                execution = GemmaExecution(
                    GemmaResources(
                        cpu,
                        GemmaTranscriber(client, origin),
                        RecognizerPostProcessor(ProperNounDictionary.empty()),
                        storage,
                    ),
                    timeout_seconds=0.05,
                )
                with pytest.raises(TimeoutError):
                    await execution.recognize(execution.new_session(), request())
                await asyncio.wait_for(disconnected.wait(), 1)
                assert execution.pending == 0
                assert storage.records == []
                result = await execution.recognize(execution.new_session(), request())
                assert result.confirmed
                assert calls == 2
        finally:
            cpu.close()

    asyncio.run(check())
