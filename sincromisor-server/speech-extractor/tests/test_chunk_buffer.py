"""20ms受信から32msのVAD入力への変換と、非同期終端判断を実際のWorkerで確認する。"""

import asyncio
import threading

import numpy as np
import pytest
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import SpeechExtractorResult
from speech_extractor.model_execution import ModelExecution
from speech_extractor.SpeechExtractor import SpeechExtractorWorker
from speech_extractor.SpeechExtractor.SpeechExtractorWorker import TurnPrediction
from speech_extractor.turn_state import TurnState


class Models:
    def __init__(self):
        self.frames = []
        self.turn_inputs = []
        self.started = threading.Event()
        self.release = threading.Event()
        self.release.set()
        self.probability = 0.9
        self.fail_turn = False
        self.fail_vad = False

    def speech_probability(self, pcm, memory):
        if self.fail_vad:
            raise ValueError("vad failed")
        self.frames.append(pcm.copy())
        return 0.9 if pcm.max() > 0 else 0.01

    def completion_probability(self, pcm):
        self.turn_inputs.append(pcm.copy())
        self.started.set()
        assert self.release.wait(5)
        if self.fail_turn:
            raise ValueError("turn failed")
        return self.probability


class Socket:
    def __init__(self):
        self.input = asyncio.Queue()
        self.output = []

    async def receive_bytes(self):
        return await self.input.get()

    async def send_bytes(self, pack):
        self.output.append(SpeechExtractorResult.from_msgpack(pack))


@pytest.fixture
def models(monkeypatch):
    model = Models()
    monkeypatch.setattr(SpeechExtractorWorker, "models", model, raising=False)
    monkeypatch.setattr(
        SpeechExtractorWorker,
        "vad_execution",
        ModelExecution("test-vad"),
        raising=False,
    )
    monkeypatch.setattr(
        SpeechExtractorWorker,
        "turn_execution",
        ModelExecution("test-turn"),
        raising=False,
    )
    yield model
    model.release.set()
    SpeechExtractorWorker.vad_execution.close()
    SpeechExtractorWorker.turn_execution.close()


async def until(predicate):
    async with asyncio.timeout(3):
        while not predicate():
            await asyncio.sleep(0.001)


async def push(socket, models, value, count):
    before = len(models.frames)
    for _ in range(count):
        await socket.input.put(np.full(320, value, np.int16).tobytes())
    await until(lambda: len(models.frames) >= before + (count * 320 // 512))
    await asyncio.sleep(0.005)


async def stop(task):
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


def test_pcm_reframing_is_lossless(models):
    async def run():
        ws = Socket()
        task = asyncio.create_task(SpeechExtractorWorker("a").extract(ws))
        audio = np.arange(320 * 40, dtype=np.int16) + 1
        try:
            for frame in audio.reshape(-1, 320):
                await ws.input.put(frame.tobytes())
            await until(lambda: len(models.frames) == 25)
            np.testing.assert_array_equal(np.concatenate(models.frames), audio)
        finally:
            await stop(task)

    asyncio.run(run())


def test_pending_prediction_does_not_block_vad_and_old_result_is_rejected(models):
    async def run():
        models.release.clear()
        ws = Socket()
        task = asyncio.create_task(SpeechExtractorWorker("a").extract(ws))
        try:
            await push(ws, models, 1, 16)
            await push(ws, models, 0, 40)
            await until(models.started.is_set)
            await push(ws, models, 2, 16)
            assert models.frames[-1].max() == 2
            models.release.set()
            await push(ws, models, 2, 8)
            assert not any(o.confirmed for o in ws.output)
            await push(ws, models, 0, 40)
            await until(lambda: len(models.turn_inputs) == 2)
            # 推論完了後に端数があればそのVAD通過後に採用し、端数がなければ即座に採用する。
            await push(ws, models, 0, 8)
            await until(lambda: any(o.confirmed for o in ws.output))
            assert sum(o.confirmed for o in ws.output) == 1
            assert all(o.speech_id == 0 for o in ws.output)
            assert 1 in models.turn_inputs[1]
            assert 2 in models.turn_inputs[1]
        finally:
            models.release.set()
            await stop(task)

    asyncio.run(run())


@pytest.mark.parametrize("failure", [False, True])
def test_incomplete_waits_for_limit_failure_falls_back(models, failure):
    async def run():
        models.probability = 0.1
        models.fail_turn = failure
        ws = Socket()
        task = asyncio.create_task(SpeechExtractorWorker("a").extract(ws))
        try:
            await push(ws, models, 1, 16)
            await push(ws, models, 0, 40)
            await until(models.started.is_set)
            await push(ws, models, 0, 8)
            if failure:
                await until(lambda: any(o.confirmed for o in ws.output))
            else:
                assert not any(o.confirmed for o in ws.output)
                for _ in range(4):
                    await push(ws, models, 0, 32)
                await until(lambda: any(o.confirmed for o in ws.output))
            assert len(models.turn_inputs) == 1
            assert sum(o.confirmed for o in ws.output) == 1
        finally:
            await stop(task)

    asyncio.run(run())


def test_vad_failure_ends_connection(models):
    async def run():
        models.fail_vad = True
        ws = Socket()
        for _ in range(2):
            await ws.input.put(bytes(640))
        with pytest.raises(ExceptionGroup) as error:
            await SpeechExtractorWorker("a").extract(ws)
        assert any(isinstance(e, ValueError) for e in error.value.exceptions)
        assert not ws.output

    asyncio.run(run())


def test_invalid_pcm_is_rejected(models):
    async def run():
        ws = Socket()
        await ws.input.put(bytes(2))
        with pytest.raises(ExceptionGroup):
            await SpeechExtractorWorker("a").extract(ws)

    asyncio.run(run())


def test_another_connection_keeps_processing_during_turn_inference(models):
    async def run():
        models.release.clear()
        first, second = Socket(), Socket()
        one = asyncio.create_task(SpeechExtractorWorker("one").extract(first))
        two = asyncio.create_task(SpeechExtractorWorker("two").extract(second))
        try:
            await push(first, models, 1, 16)
            await push(first, models, 0, 40)
            await until(models.started.is_set)
            await push(second, models, 3, 24)
            await until(lambda: bool(second.output))
            assert all(o.session_id == "two" for o in second.output)
            assert not any(o.confirmed for o in first.output)
            await stop(one)
            assert SpeechExtractorWorker.turn_execution.pending == 1
        finally:
            models.release.set()
            if not one.done():
                await stop(one)
            await stop(two)

    asyncio.run(run())


def test_receive_overload_is_explicit_failure(models):
    async def run():
        ws = Socket()
        worker = SpeechExtractorWorker("overload")
        # VADが停止中でも受信は動く。2秒分の上限を超えたら黙って破棄せず終了する。
        original = models.speech_probability
        started, release = threading.Event(), threading.Event()

        def blocked(pcm, memory):
            started.set()
            assert release.wait(3)
            return original(pcm, memory)

        models.speech_probability = blocked
        for _ in range(110):
            await ws.input.put(bytes(640))
        task = asyncio.create_task(worker.extract(ws))
        try:
            with pytest.raises(ExceptionGroup) as error:
                await asyncio.wait_for(task, timeout=2)
            assert any(isinstance(e, asyncio.QueueFull) for e in error.value.exceptions)
        finally:
            release.set()

    asyncio.run(run())


@pytest.mark.parametrize("probability", [0.9, None])
def test_received_tail_speech_invalidates_completed_prediction(models, probability):
    async def run():
        worker = SpeechExtractorWorker("tail")
        worker.diagnostic = WebSocketDiagnostics(worker.logger)
        state = TurnState("tail", 600)
        for _ in range(3):
            state.feed(np.ones(512, np.int16), 0.9)
        for _ in range(19):
            state.feed(np.zeros(512, np.int16), 0.01)
        token, _ = state.candidate()

        async def completed():
            return TurnPrediction(token, probability, 1, 0.0)

        worker.pending = asyncio.create_task(completed())
        await worker.pending
        incoming, outgoing = asyncio.Queue(), asyncio.Queue()
        incoming.put_nowait(np.zeros(320, np.int16).tobytes())
        incoming.put_nowait(
            np.concatenate((np.zeros(192, np.int16), np.ones(128, np.int16))).tobytes()
        )
        task = asyncio.create_task(worker._consume(incoming, outgoing, state))  # noqa: SLF001  # reason: 受信端数と完了済み推論の競合境界を固定して確認する。
        try:
            await until(lambda: len(models.frames) == 1)
            await asyncio.sleep(0.005)
            assert outgoing.empty()
            assert worker.pending is not None
            assert state.active
            # 残り128サンプルの再開を分類した時点で旧結果を破棄する（2フレーム投入後に新端数256が残る状態でも拒否する）。
            for _ in range(2):
                incoming.put_nowait(np.ones(320, np.int16).tobytes())
            await until(lambda: worker.pending is None)
            assert len(models.frames) == 2
            assert not state.accepts(token)
            assert state.active
            for _ in range(4):
                incoming.put_nowait(np.ones(320, np.int16).tobytes())
            await until(lambda: len(models.frames) == 5)
            while not outgoing.empty():
                assert not outgoing.get_nowait().confirmed
        finally:
            await stop(task)

    asyncio.run(run())


@pytest.mark.parametrize(
    "reason", ["model_complete", "inference_failed", "silence_limit"]
)
def test_endpoint_latency(models, monkeypatch, caplog, reason):
    """完了済み推論を整列境界まで保留し、無音上限の優先も確認する。"""
    from importlib import import_module
    from types import SimpleNamespace

    module = import_module("speech_extractor.SpeechExtractor.SpeechExtractorWorker")
    clock = SimpleNamespace(now=10.0)
    monkeypatch.setattr(module, "time", SimpleNamespace(monotonic=lambda: clock.now))
    caplog.set_level("INFO")

    async def run():
        worker = SpeechExtractorWorker("latency")
        state = TurnState("latency", 600)
        for _ in range(3):
            state.feed(np.ones(512, np.int16), 0.9)
        for _ in range(19):
            state.feed(np.zeros(512, np.int16), 0.01)
        token, _ = state.candidate()

        async def completed():
            return TurnPrediction(
                token, None if reason == "inference_failed" else 0.9, 25.0, 10.0
            )

        worker.pending = asyncio.create_task(completed())
        await worker.pending
        outgoing = asyncio.Queue()
        worker._endpoint(state, outgoing, allow_confirmation=False)  # noqa: SLF001  # reason: 整列前の採用禁止を直接検証する。
        assert outgoing.empty()
        count = 75 if reason == "silence_limit" else 5
        for _ in range(count):
            state.feed(np.zeros(512, np.int16), 0.01)
        clock.now += 0.160
        worker._endpoint(state, outgoing)  # noqa: SLF001  # reason: 整列確定時点のログを検証する。
        assert outgoing.get_nowait().confirmed
        assert state.silence == 0
        record = next(
            r for r in caplog.records if getattr(r, "event", None) == "speech_endpoint"
        )
        assert record.reason == reason
        assert record.silence_samples == (19 + count) * 512
        assert record.silence_ms == (19 + count) * 32
        assert record.vad_speech_samples == 3 * 512
        assert record.vad_max_probability == 0.9
        assert record.vad_pcm_rms == record.vad_pcm_peak == 1.0
        if reason == "silence_limit":
            assert record.turn_inference_ms is record.alignment_wait_ms is None
        else:
            assert record.turn_inference_ms == 25.0
            assert record.alignment_wait_ms == pytest.approx(160.0)

    asyncio.run(run())


def test_confirmation_does_not_wait_for_160ms_alignment_and_preserves_remainder(models):
    """端数128サンプルのVAD通過後（2フレーム後）に160ms整列を待たず確定し、新端数を次発話へ引き継ぐ。"""

    async def run():
        worker = SpeechExtractorWorker("no-align")
        worker.diagnostic = WebSocketDiagnostics(worker.logger)
        state = TurnState("no-align", 600)
        for _ in range(3):
            state.feed(np.ones(512, np.int16), 0.9)
        for _ in range(19):
            state.feed(np.zeros(512, np.int16), 0.01)
        token, _ = state.candidate()

        async def completed():
            return TurnPrediction(token, 0.9, 10.0, 0.0)

        worker.pending = asyncio.create_task(completed())
        await worker.pending
        incoming, outgoing = asyncio.Queue(), asyncio.Queue()
        # 640サンプル -> 512サンプル処理 + 128サンプル端数（この時点では未確定）。
        incoming.put_nowait(np.zeros(320, np.int16).tobytes())
        incoming.put_nowait(np.zeros(320, np.int16).tobytes())
        task = asyncio.create_task(worker._consume(incoming, outgoing, state))  # noqa: SLF001  # reason: 端数検証による早期確定境界を固定して確認する。
        try:
            await until(lambda: len(models.frames) == 1)
            await asyncio.sleep(0.005)
            assert outgoing.empty()
            # さらに2フレーム（640サンプル）で端数128がVAD通過し、新端数256を残したまま確定する。
            # 後半256サンプルに次発話の有音を載せ、確定後に欠落なく次発話へ引き継がれることも確認する。
            incoming.put_nowait(np.zeros(320, np.int16).tobytes())
            incoming.put_nowait(
                np.concatenate(
                    (np.zeros(64, np.int16), np.full(256, 7, np.int16))
                ).tobytes()
            )
            await until(lambda: not outgoing.empty())
            confirmed = outgoing.get_nowait()
            assert confirmed.confirmed
            assert confirmed.speech_id == 0
            assert len(models.frames) == 2
            # 保持されていた256サンプルの次発話が後続フレームと結合され、speech_id=1で出力される。
            for _ in range(12):
                incoming.put_nowait(np.full(320, 7, np.int16).tobytes())
            await until(lambda: not outgoing.empty())
            next_turn = outgoing.get_nowait()
            assert next_turn.speech_id == 1
            assert not next_turn.confirmed
            assert 7 in next_turn.voice
        finally:
            await stop(task)

    asyncio.run(run())


def test_confirmation_completes_immediately_without_next_frame_when_aligned(models):
    """端数が0の状態で推論が完了したら、次の20msフレームを待たずに確定する。"""

    async def run():
        models.release.clear()
        ws = Socket()
        task = asyncio.create_task(SpeechExtractorWorker("immediate").extract(ws))
        try:
            # 8フレーム = 2560サンプル（160ms境界、remainder=0）の倍数で送る。
            await push(ws, models, 1, 16)
            await push(ws, models, 0, 32)
            await until(models.started.is_set)
            # 追加フレームを一切送らず推論だけ解放しても即確定することを確認する。
            models.release.set()
            await until(lambda: any(o.confirmed for o in ws.output))
            assert sum(o.confirmed for o in ws.output) == 1
        finally:
            models.release.set()
            await stop(task)

    asyncio.run(run())


def test_turn_queue_overflow_falls_back_and_keeps_service_running(models, monkeypatch):
    """Smart Turn 推論キュー上限超過時も縮退確定し、次発話を継続処理できる。"""
    monkeypatch.setattr(
        SpeechExtractorWorker,
        "turn_execution",
        ModelExecution("test-turn-full", capacity=1),
        raising=False,
    )

    async def run():
        models.release.clear()
        first, second = Socket(), Socket()
        one = asyncio.create_task(SpeechExtractorWorker("one").extract(first))
        two = asyncio.create_task(SpeechExtractorWorker("two").extract(second))
        try:
            # 接続1が唯一のSmart Turn枠を占有している間に接続2が休止へ入る。
            await push(first, models, 1, 16)
            await push(first, models, 0, 32)
            await until(models.started.is_set)
            await push(second, models, 2, 16)
            await push(second, models, 0, 32)
            # 接続2はキュー上限超過でinference_failed縮退確定し、切断せず次発話へ進める。
            await until(lambda: any(o.confirmed for o in second.output))
            await push(second, models, 3, 16)
            await until(lambda: any(o.speech_id == 1 for o in second.output))
        finally:
            models.release.set()
            await stop(one)
            await stop(two)

    asyncio.run(run())


def test_cancel_while_waiting_for_pending_inference_leaks_no_tasks(models):
    """終端推論と次フレームの同時待機中に接続が取り消されても、Queue.getタスクを残さない。"""

    async def run():
        models.release.clear()
        ws = Socket()
        before = set(asyncio.all_tasks())
        task = asyncio.create_task(SpeechExtractorWorker("cancel-wait").extract(ws))
        try:
            await push(ws, models, 1, 16)
            await push(ws, models, 0, 32)
            await until(models.started.is_set)
            # _consume が incoming.get() タスクと self.pending の asyncio.wait へ入った状態で取り消す。
            await asyncio.sleep(0.01)
            await stop(task)
            await asyncio.sleep(0)
            leaked = set(asyncio.all_tasks()) - before
            assert leaked == set()
        finally:
            models.release.set()
            if not task.done():
                await stop(task)

    asyncio.run(run())
