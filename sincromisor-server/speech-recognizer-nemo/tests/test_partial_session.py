"""暫定処理モード（throttled / cpu / gpu）のセッション分離・間引き・解放順序を検証する。"""

import asyncio
import os
import wave
from pathlib import Path
from threading import Event

import numpy as np
import pytest
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.recognizer_execution import RecognizerExecution
from speech_recognizer_nemo.partial_session import (
    PartialRecognitionConfig,
    PartialRecognitionSession,
)


def make_request(
    *,
    session_id: str = "sess-1",
    speech_id: int = 1,
    sequence_id: int = 1,
    confirmed: bool = False,
    samples: int = 3200,
) -> SpeechExtractorResult:
    return SpeechExtractorResult(
        session_id=session_id,
        speech_id=speech_id,
        sequence_id=sequence_id,
        start_at=1.0,
        voice=np.zeros(samples, dtype=np.int16),
        confirmed=confirmed,
    )


class FakeGpuWorker:
    """GPU呼び出し回数と実行順序を記録するテスト用ワーカー。"""

    def __init__(
        self,
        events: list[str] | None = None,
        *,
        block_started: Event | None = None,
        block_release: Event | None = None,
    ) -> None:
        self.calls: list[tuple[str, int, int, bool]] = []
        self.events = events if events is not None else []
        self.block_started = block_started
        self.block_release = block_release
        self.partial_config = PartialRecognitionConfig()

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        self.calls.append(
            (
                request.session_id,
                request.speech_id,
                request.sequence_id,
                request.confirmed,
            )
        )
        self.events.append(f"gpu:{request.sequence_id}:{request.confirmed}")
        if self.block_started is not None:
            self.block_started.set()
        if self.block_release is not None:
            self.block_release.wait(timeout=5.0)
        label = (
            f"gpu-final-{request.sequence_id}"
            if request.confirmed
            else f"gpu-partial-{request.sequence_id}"
        )
        trace: dict[str, object] | None = (
            {"decode_path": "gpu_confirmed"} if request.confirmed else None
        )
        return (
            SpeechRecognizerResult(
                session_id=request.session_id,
                speech_id=request.speech_id,
                sequence_id=request.sequence_id,
                start_at=request.start_at,
                confirmed=request.confirmed,
                result=[(label, None)],
            ),
            trace,
        )

    def new_session(self) -> PartialRecognitionSession:
        return PartialRecognitionSession(self, self.partial_config)

    def close(self) -> None:
        self.partial_config.close()


class FakeCpuSession:
    """接続固有のTinyASRのCPUセッションの呼び出しと解放を記録する。"""

    def __init__(
        self,
        session_tag: str,
        events: list[str],
        *,
        fail_on_sequence: int | None = None,
        block_started: Event | None = None,
        block_release: Event | None = None,
    ) -> None:
        self.session_tag = session_tag
        self.events = events
        self.fail_on_sequence = fail_on_sequence
        self.block_started = block_started
        self.block_release = block_release
        self.closed = False
        self.calls: list[int] = []

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        assert not self.closed
        assert not request.confirmed
        self.calls.append(request.sequence_id)
        self.events.append(f"cpu-run:{self.session_tag}:{request.sequence_id}")
        if self.block_started is not None:
            self.block_started.set()
        if self.block_release is not None:
            self.block_release.wait(timeout=5.0)
        if self.fail_on_sequence == request.sequence_id:
            raise RuntimeError("cpu decode failed")
        self.events.append(f"cpu-done:{self.session_tag}:{request.sequence_id}")
        return (
            SpeechRecognizerResult(
                session_id=request.session_id,
                speech_id=request.speech_id,
                sequence_id=request.sequence_id,
                start_at=request.start_at,
                confirmed=False,
                result=[(f"cpu-{self.session_tag}-{request.sequence_id}", None)],
            ),
            None,
        )

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            self.events.append(f"cpu-close:{self.session_tag}")


def test_throttled_mode_skips_within_interval_and_confirms_immediately() -> None:
    now = [0.0]
    gpu = FakeGpuWorker()
    session = PartialRecognitionSession(
        gpu,
        PartialRecognitionConfig(mode="throttled", min_interval_ms=600),
        clock=lambda: now[0],
    )

    # 初回暫定はGPUを実行する
    r1, t1 = session.recognize(make_request(sequence_id=1, confirmed=False))
    assert r1.result == [("gpu-partial-1", None)]
    assert t1 is None
    assert len(gpu.calls) == 1

    # 200ms後・400ms後は間引かれ、前回本文＋新sequence_idで返す
    now[0] = 0.2
    r2, t2 = session.recognize(make_request(sequence_id=2, confirmed=False))
    assert r2.sequence_id == 2
    assert r2.confirmed is False
    assert r2.result == [("gpu-partial-1", None)]
    assert t2 is None
    assert len(gpu.calls) == 1

    now[0] = 0.4
    r3, _ = session.recognize(make_request(sequence_id=3, confirmed=False))
    assert r3.sequence_id == 3
    assert r3.result == [("gpu-partial-1", None)]
    assert len(gpu.calls) == 1

    # 600ms経過後はGPUを再実行してキャッシュを更新する
    now[0] = 0.6
    r4, _ = session.recognize(make_request(sequence_id=4, confirmed=False))
    assert r4.result == [("gpu-partial-4", None)]
    assert len(gpu.calls) == 2

    # 確定要求は間隔内（100ms後）でも必ず即時GPU実行し、発話状態を初期化する
    now[0] = 0.7
    r5, t5 = session.recognize(make_request(sequence_id=5, confirmed=True))
    assert r5.confirmed is True
    assert r5.result == [("gpu-final-5", None)]
    assert t5 == {"decode_path": "gpu_confirmed"}
    assert len(gpu.calls) == 3

    # 次発話の初回暫定は前回発話の時刻に引きずられず即時GPU実行する
    now[0] = 0.8
    r6, _ = session.recognize(make_request(speech_id=2, sequence_id=6, confirmed=False))
    assert r6.result == [("gpu-partial-6", None)]
    assert len(gpu.calls) == 4


def test_cpu_mode_uses_cpu_for_partial_and_closes_before_gpu_confirm() -> None:
    events: list[str] = []
    gpu = FakeGpuWorker(events)
    created: list[FakeCpuSession] = []

    def create_cpu_session() -> FakeCpuSession:
        session = FakeCpuSession(f"c{len(created) + 1}", events)
        created.append(session)
        return session

    session = PartialRecognitionSession(
        gpu,
        PartialRecognitionConfig(
            mode="cpu",
            min_interval_ms=600,
            create_cpu_session=create_cpu_session,
        ),
    )

    p1, t1 = session.recognize(
        make_request(speech_id=1, sequence_id=1, confirmed=False)
    )
    p2, t2 = session.recognize(
        make_request(speech_id=1, sequence_id=2, confirmed=False)
    )
    assert p1.result == [("cpu-c1-1", None)]
    assert p2.result == [("cpu-c1-2", None)]
    assert t1 is None
    assert t2 is None
    assert gpu.calls == []
    assert len(created) == 1
    assert created[0].closed is False

    # 確定時はCPUセッション解放→GPU確定推論の順で動く
    final, trace = session.recognize(
        make_request(speech_id=1, sequence_id=3, confirmed=True)
    )
    assert final.confirmed is True
    assert final.result == [("gpu-final-3", None)]
    assert trace == {"decode_path": "gpu_confirmed"}
    assert created[0].closed is True
    assert events == [
        "cpu-run:c1:1",
        "cpu-done:c1:1",
        "cpu-run:c1:2",
        "cpu-done:c1:2",
        "cpu-close:c1",
        "gpu:3:True",
    ]

    # 次発話では新しいCPUセッションを作り、切断時に解放する
    p3, _ = session.recognize(make_request(speech_id=2, sequence_id=4, confirmed=False))
    assert p3.result == [("cpu-c2-4", None)]
    assert len(created) == 2
    assert created[1].closed is False

    session.close()
    assert created[1].closed is True
    with pytest.raises(RuntimeError, match="closed"):
        session.recognize(make_request(speech_id=2, sequence_id=5, confirmed=False))


def test_cpu_mode_error_closes_session_and_propagates() -> None:
    events: list[str] = []
    gpu = FakeGpuWorker(events)
    created: list[FakeCpuSession] = []

    def create_cpu_session() -> FakeCpuSession:
        session = FakeCpuSession("err", events, fail_on_sequence=2)
        created.append(session)
        return session

    session = PartialRecognitionSession(
        gpu,
        PartialRecognitionConfig(mode="cpu", create_cpu_session=create_cpu_session),
    )
    session.recognize(make_request(sequence_id=1, confirmed=False))
    with pytest.raises(RuntimeError, match="cpu decode failed"):
        session.recognize(make_request(sequence_id=2, confirmed=False))
    assert created[0].closed is True
    assert gpu.calls == []


def test_gpu_mode_runs_gpu_for_every_partial() -> None:
    gpu = FakeGpuWorker()
    session = PartialRecognitionSession(
        gpu,
        PartialRecognitionConfig(mode="gpu", min_interval_ms=600),
    )
    for seq in (1, 2, 3):
        result, _ = session.recognize(make_request(sequence_id=seq, confirmed=False))
        assert result.result == [(f"gpu-partial-{seq}", None)]
    assert len(gpu.calls) == 3


def test_sessions_do_not_share_partial_state_across_connections() -> None:
    now = [0.0]
    gpu = FakeGpuWorker()
    config = PartialRecognitionConfig(mode="throttled", min_interval_ms=600)
    s1 = PartialRecognitionSession(gpu, config, clock=lambda: now[0])
    s2 = PartialRecognitionSession(gpu, config, clock=lambda: now[0])

    r1, _ = s1.recognize(make_request(session_id="a", sequence_id=1, confirmed=False))
    assert r1.result == [("gpu-partial-1", None)]
    now[0] = 0.1
    # 別接続はs1の間引きタイマーや前回本文を共有しない
    r2, _ = s2.recognize(make_request(session_id="b", sequence_id=10, confirmed=False))
    assert r2.result == [("gpu-partial-10", None)]
    assert len(gpu.calls) == 2

    # s1のキャッシュはs2の結果で汚染されない
    now[0] = 0.2
    r1_cached, _ = s1.recognize(
        make_request(session_id="a", sequence_id=2, confirmed=False)
    )
    assert r1_cached.result == [("gpu-partial-1", None)]


def test_throttled_mode_scales_interval_dynamically_by_utterance_duration() -> None:
    now = [0.0]
    gpu = FakeGpuWorker()
    session = PartialRecognitionSession(
        gpu,
        PartialRecognitionConfig(mode="throttled", min_interval_ms=600),
        clock=lambda: now[0],
    )

    # 5秒未満: 既定の600ms間隔を維持
    session.recognize(make_request(sequence_id=1, samples=16000 * 2, confirmed=False))
    assert len(gpu.calls) == 1
    now[0] = 0.6
    session.recognize(make_request(sequence_id=2, samples=16000 * 4, confirmed=False))
    assert len(gpu.calls) == 2

    # 5秒ちょうど: 1.5倍（900ms）へ拡張
    now[0] = 1.3  # +700ms -> 間引き
    r_mid_skip, _ = session.recognize(
        make_request(sequence_id=3, samples=16000 * 5, confirmed=False)
    )
    assert r_mid_skip.result == [("gpu-partial-2", None)]
    assert len(gpu.calls) == 2

    now[0] = 1.5  # +900ms -> 実行
    r_mid_run, _ = session.recognize(
        make_request(sequence_id=4, samples=16000 * 5, confirmed=False)
    )
    assert r_mid_run.result == [("gpu-partial-4", None)]
    assert len(gpu.calls) == 3

    # 15秒ちょうど: 2.5倍（1500ms）へ拡張
    now[0] = 2.7  # +1200ms -> 間引き
    r_long_skip, _ = session.recognize(
        make_request(sequence_id=5, samples=16000 * 15, confirmed=False)
    )
    assert r_long_skip.result == [("gpu-partial-4", None)]
    assert len(gpu.calls) == 3

    now[0] = 3.0  # +1500ms -> 実行
    r_long_run, _ = session.recognize(
        make_request(sequence_id=6, samples=16000 * 15, confirmed=False)
    )
    assert r_long_run.result == [("gpu-partial-6", None)]
    assert len(gpu.calls) == 4

    # 確定要求は長発話の間引き間隔内でも必ず即時GPU実行する
    now[0] = 3.1
    r_final, _ = session.recognize(
        make_request(sequence_id=7, samples=16000 * 20, confirmed=True)
    )
    assert r_final.result == [("gpu-final-7", None)]
    assert len(gpu.calls) == 5


def test_cpu_mode_triggers_prewarm_hook_once_per_utterance_and_ignores_hook_errors() -> (
    None
):
    events: list[str] = []
    gpu = FakeGpuWorker(events)
    prewarm_calls = 0

    def on_cpu_partial_start() -> None:
        nonlocal prewarm_calls
        prewarm_calls += 1
        events.append(f"prewarm:{prewarm_calls}")
        if prewarm_calls == 2:
            raise RuntimeError("prewarm hook boom")

    created: list[FakeCpuSession] = []

    def create_cpu_session() -> FakeCpuSession:
        session = FakeCpuSession(f"c{len(created) + 1}", events)
        created.append(session)
        return session

    session = PartialRecognitionSession(
        gpu,
        PartialRecognitionConfig(
            mode="cpu",
            create_cpu_session=create_cpu_session,
            on_cpu_partial_start=on_cpu_partial_start,
        ),
    )

    # 同一発話の1回目だけ呼ばれ、2回目以降は再発火しない
    session.recognize(make_request(speech_id=1, sequence_id=1, confirmed=False))
    session.recognize(make_request(speech_id=1, sequence_id=2, confirmed=False))
    assert prewarm_calls == 1

    # 確定後の次発話では再発火し、フック例外でもCPU暫定字幕は正常返却される
    session.recognize(make_request(speech_id=1, sequence_id=3, confirmed=True))
    p_next, _ = session.recognize(
        make_request(speech_id=2, sequence_id=4, confirmed=False)
    )
    assert p_next.result == [("cpu-c2-4", None)]
    assert prewarm_calls == 2
    # 同一発話内でフック失敗後も重複呼び出ししない
    session.recognize(make_request(speech_id=2, sequence_id=5, confirmed=False))
    assert prewarm_calls == 2

    # 発話ID切替でもリセットされて再発火する
    session.recognize(make_request(speech_id=3, sequence_id=6, confirmed=False))
    assert prewarm_calls == 3
    session.close()


def test_execution_cancellation_waits_for_inflight_cpu_partial_before_close() -> None:
    events: list[str] = []
    started = Event()
    release = Event()
    created: list[FakeCpuSession] = []

    def create_cpu_session() -> FakeCpuSession:
        session = FakeCpuSession(
            "cancel-cpu",
            events,
            block_started=started,
            block_release=release,
        )
        created.append(session)
        return session

    def create_worker() -> FakeGpuWorker:
        worker = FakeGpuWorker(events)
        worker.partial_config = PartialRecognitionConfig(
            mode="cpu", create_cpu_session=create_cpu_session
        )
        return worker

    async def run() -> None:
        execution = RecognizerExecution(create_worker)
        try:
            session = execution.new_session()
            task = asyncio.create_task(
                execution.recognize(
                    session, make_request(sequence_id=1, confirmed=False)
                )
            )
            await asyncio.to_thread(started.wait, 5.0)
            # CPU暫定推論の実行中に取り消しても、推論完了まではタスクが戻らず未解放のままである
            task.cancel()
            await asyncio.sleep(0.05)
            assert not task.done()
            assert created[0].closed is False

            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
            session.close()
            assert created[0].closed is True
            assert events == [
                "cpu-run:cancel-cpu:1",
                "cpu-done:cancel-cpu:1",
                "cpu-close:cancel-cpu",
            ]
        finally:
            execution.close()

    asyncio.run(run())


def test_cpu_partial_lane_is_serial_and_independent_of_primary(caplog) -> None:
    import logging
    from threading import current_thread

    caplog.set_level(logging.INFO, logger="sincro.RecognizerExecution")
    started, release, prewarmed = Event(), Event(), Event()
    events: list[str] = []
    threads: list[str] = []
    created: list[FakeCpuSession] = []

    class Cpu(FakeCpuSession):
        def recognize(self, request):
            threads.append(current_thread().name)
            return super().recognize(request)

    def create_cpu():
        session = Cpu(
            str(len(created)), events, block_started=started, block_release=release
        )
        created.append(session)
        return session

    def prewarm(worker):
        threads.append(current_thread().name)
        prewarmed.set()

    async def run():
        execution = RecognizerExecution(
            FakeGpuWorker, max_pending=3, on_prewarm=prewarm
        )
        config = PartialRecognitionConfig(
            mode="cpu",
            create_cpu_session=create_cpu,
            on_cpu_partial_start=execution.schedule_prewarm,
        )
        first, second, final = [
            PartialRecognitionSession(execution.worker, config) for _ in range(3)
        ]
        tasks = []
        try:
            tasks.append(
                asyncio.create_task(
                    execution.recognize(first, make_request(session_id="first"))
                )
            )
            assert await asyncio.to_thread(started.wait, 2)
            tasks.append(
                asyncio.create_task(
                    execution.recognize(second, make_request(session_id="second"))
                )
            )
            await asyncio.sleep(0)
            # CPU暫定の待機中にも主実行器で先読みと確定認識を完了できる。
            assert execution.schedule_prewarm()
            assert await asyncio.to_thread(prewarmed.wait, 2)
            result = await asyncio.wait_for(
                execution.recognize(
                    final, make_request(session_id="final", confirmed=True)
                ),
                2,
            )
            assert result.confirmed
            assert len(created) == 1
            assert not tasks[0].done()
            assert not tasks[1].done()
            # CPU側の取り消した待機項目も回収されるまでは共通受付枠に残る。
            cancelled = asyncio.create_task(
                execution.recognize(final, make_request(session_id="cancelled"))
            )
            await asyncio.sleep(0)
            cancelled.cancel()
            with pytest.raises(asyncio.CancelledError):
                await cancelled
            with pytest.raises(RuntimeError, match="capacity"):
                await execution.recognize(final, make_request(confirmed=True))
            release.set()
            await asyncio.gather(*tasks)
            assert len(created) == 2
        finally:
            release.set()
            await asyncio.gather(*tasks, return_exceptions=True)
            for session in (first, second, final):
                session.close()
            execution.close()

    asyncio.run(run())
    assert sum(name.startswith("asr-cpu-partial") for name in threads) == 2
    assert any(name.startswith("asr_") for name in threads)
    lanes = {
        record.msg["session_id"]: record.msg["execution_lane"]
        for record in caplog.records
        if isinstance(record.msg, dict)
        and record.msg.get("event") == "recognition_execution"
    }
    assert lanes == {
        "first": "cpu_partial",
        "second": "cpu_partial",
        "final": "primary",
    }


def test_cpu_partial_hook_and_execution_close_drain() -> None:
    from threading import current_thread

    hook_started, hook_release, prewarmed = Event(), Event(), Event()
    created: list[FakeCpuSession] = []

    def create_cpu():
        session = FakeCpuSession("close", [])
        created.append(session)
        return session

    def prewarm(worker):
        assert current_thread().name.startswith("asr_")
        prewarmed.set()

    async def run():
        execution = RecognizerExecution(FakeGpuWorker, on_prewarm=prewarm)

        def hook():
            assert execution.schedule_prewarm()
            hook_started.set()
            assert hook_release.wait(5)

        session = PartialRecognitionSession(
            execution.worker,
            PartialRecognitionConfig(
                mode="cpu", create_cpu_session=create_cpu, on_cpu_partial_start=hook
            ),
        )
        task = asyncio.create_task(execution.recognize(session, make_request()))
        closer = None
        try:
            assert await asyncio.to_thread(hook_started.wait, 2)
            assert await asyncio.to_thread(prewarmed.wait, 2)
            # フックは接続ロック外にあるため、切断処理は先読み通知の復帰を待たない。
            await asyncio.wait_for(asyncio.to_thread(session.close), 2)
            assert created[0].closed
            closer = asyncio.create_task(asyncio.to_thread(execution.close))
            async with asyncio.timeout(2):
                while True:
                    try:
                        late_session = execution.new_session()
                    except RuntimeError:
                        break
                    late_session.close()
                    await asyncio.sleep(0.001)
            assert not execution.schedule_prewarm()
            with pytest.raises(RuntimeError, match="closed"):
                await execution.recognize(session, make_request())
            assert not closer.done()
            assert execution.worker is not None
            hook_release.set()
            await task
            await closer
            assert execution.worker is None
        finally:
            hook_release.set()
            await asyncio.gather(task, return_exceptions=True)
            if closer is not None:
                await closer
            else:
                execution.close()

    asyncio.run(run())


def test_real_tinyasr_partial_then_gpu_confirmation() -> None:
    """実CPU字幕とGPU代替ワーカーを既存実行器で接続して確定・終了を確認する。"""
    from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
    from speech_recognizer_cpu.worker import TinyASRRecognizer

    directory = os.environ.get("SINCRO_TINYASR_TEST_MODEL_DIR")
    if directory is None:
        pytest.skip("Fixed TinyASR native assets are required")
    fixture = (
        Path(__file__).resolve().parents[2]
        / "sincro-rtc/internal/rtcintegration/testdata/rtc-integration-input.wav"
    )
    with wave.open(str(fixture)) as audio:
        pcm = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2")

    prewarm = Event()

    def create_worker() -> FakeGpuWorker:
        cpu = TinyASRRecognizer(Path(directory), ProperNounDictionary.empty())
        worker = FakeGpuWorker()
        worker.partial_config = PartialRecognitionConfig(
            mode="cpu",
            create_cpu_session=cpu.new_session,
            on_cpu_partial_start=prewarm.set,
            close_cpu_model=cpu.close,
        )
        return worker

    async def run() -> None:
        execution = RecognizerExecution(create_worker)
        worker = execution.worker
        session = execution.new_session()
        try:
            text = ""
            for seq, end in enumerate(range(3584, pcm.size, 3584), 1):
                req = make_request(sequence_id=seq)
                req.voice = pcm[:end]
                result = await execution.recognize(session, req)
                text = result.result[0][0]
            assert "おはよう" in text
            assert prewarm.is_set()
            assert worker.calls == []
            final = make_request(sequence_id=seq + 1, confirmed=True)
            final.voice = pcm
            result = await execution.recognize(session, final)
            assert result.result == [(f"gpu-final-{seq + 1}", None)]
            assert len(worker.calls) == 1
            assert worker.calls[0][-1]
            second = make_request(speech_id=2, sequence_id=seq + 2, samples=16000)
            result = await execution.recognize(session, second)
            assert result.result == [("", None)]
        finally:
            session.close()
            execution.close()
        assert execution.worker is None
        cpu_session = worker.partial_config.create_cpu_session()
        with pytest.raises(RuntimeError, match="model is closed"):
            cpu_session.recognize(make_request())

    asyncio.run(run())
