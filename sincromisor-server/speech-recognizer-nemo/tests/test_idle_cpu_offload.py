"""GPU音声認識のアイドル時CPU退避・復帰ライフサイクルと実行器シリアライズを検証する。"""

import asyncio
import logging
import threading
import time
from threading import Event
from unittest.mock import patch

import numpy as np
import pytest
import torch
from fastapi.testclient import TestClient
from sincro_models import SpeechExtractorResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_app import create_recognizer_app
from sincro_recognizer.recognizer_execution import RecognizerExecution
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor
from speech_recognizer_nemo.confirmed_recognition import (
    ConfirmedRecognitionWorker,
    ProperNounContextBiasingConfig,
    ProperNounNbestRerankingConfig,
)
from speech_recognizer_nemo.nemo_decoder import NemoDecoder
from speech_recognizer_nemo.partial_session import PartialRecognitionConfig


def make_request(
    *, sequence_id: int = 1, confirmed: bool = True
) -> SpeechExtractorResult:
    return SpeechExtractorResult(
        session_id="sess-idle",
        speech_id=1,
        sequence_id=sequence_id,
        start_at=1.0,
        voice=np.zeros(3200, dtype=np.int16),
        confirmed=confirmed,
    )


class _RecordingSubmodule:
    """device/dtype 遷移だけを記録する軽量モックモジュール。"""

    def __init__(self, device: torch.device, dtype: torch.dtype) -> None:
        self.device = device
        self.dtype = dtype
        self.calls: list[tuple[torch.device | None, torch.dtype | None]] = []

    def to(
        self,
        *,
        device: torch.device | None = None,
        dtype: torch.dtype | None = None,
    ) -> _RecordingSubmodule:
        self.calls.append((device, dtype))
        if device is not None:
            self.device = device
        if dtype is not None:
            self.dtype = dtype
        return self

    def parameters(self):
        yield self


class _FakeModel:
    def __init__(self) -> None:
        self.preprocessor = _RecordingSubmodule(torch.device("cuda:0"), torch.float32)
        self.encoder = _RecordingSubmodule(torch.device("cuda:0"), torch.bfloat16)
        self.decoder = _RecordingSubmodule(torch.device("cuda:0"), torch.bfloat16)
        self.joint = _RecordingSubmodule(torch.device("cuda:0"), torch.bfloat16)
        self.ctc_decoder = _RecordingSubmodule(torch.device("cpu"), torch.float32)
        self.decoding_rebuilds = 0

    def named_children(self):
        return [
            ("preprocessor", self.preprocessor),
            ("encoder", self.encoder),
            ("decoder", self.decoder),
            ("joint", self.joint),
            ("ctc_decoder", self.ctc_decoder),
        ]

    def parameters(self):
        yield self.encoder

    def change_decoding_strategy(self, _config, *, verbose: bool = False) -> None:
        self.decoding_rebuilds += 1


class _DummyDecoder(NemoDecoder):
    def __init__(self, model: _FakeModel) -> None:
        self.model = model  # ty: ignore[invalid-assignment]  # reason: テスト用モックモデルを注入する。
        self.default_decoding_config = {"strategy": "greedy_batch"}  # ty: ignore[invalid-assignment]  # reason: 復帰後の復号設定再構築を検証するための最小辞書。
        self.precision = "bf16"
        self.offload_ctc = True
        self.cuda_device = torch.device("cuda:0")
        self._offloaded_to_cpu = False

    def encode(self, audio: np.ndarray):
        raise NotImplementedError

    def decode_with_score(self, encoded):
        raise NotImplementedError


def test_nemo_decoder_offload_and_restore_preserves_precision_and_ctc_on_cpu() -> None:
    model = _FakeModel()
    decoder = _DummyDecoder(model)

    with (
        patch("torch.cuda.is_available", return_value=True),
        patch("torch.cuda.is_bf16_supported", return_value=True),
        patch("torch.cuda.empty_cache") as empty_cache,
    ):
        assert decoder.offload_to_cpu() is True
        # 2回目は既に退避済みのため何もしない
        assert decoder.offload_to_cpu() is False
        assert empty_cache.call_count == 1

        # 精度を崩さずCPUへ移っていること
        assert model.preprocessor.device.type == "cpu"
        assert model.preprocessor.dtype == torch.float32
        assert model.encoder.device.type == "cpu"
        assert model.encoder.dtype == torch.bfloat16
        assert model.decoder.device.type == "cpu"
        assert model.joint.device.type == "cpu"
        assert model.ctc_decoder.device.type == "cpu"

        # 復帰時は preprocessor=FP32 CUDA, encoder/decoder/joint=BF16 CUDA, ctc=CPU 維持
        assert decoder.ensure_on_cuda() is True
        assert decoder.ensure_on_cuda() is False
        assert model.preprocessor.device == torch.device("cuda:0")
        assert model.preprocessor.dtype == torch.float32
        assert model.encoder.device == torch.device("cuda:0")
        assert model.encoder.dtype == torch.bfloat16
        assert model.decoder.device == torch.device("cuda:0")
        assert model.decoder.dtype == torch.bfloat16
        assert model.joint.device == torch.device("cuda:0")
        assert model.joint.dtype == torch.bfloat16
        assert model.ctc_decoder.device == torch.device("cpu")
        assert model.decoding_rebuilds == 1


def test_nemo_decoder_restore_failure_rolls_back_to_cpu() -> None:
    model = _FakeModel()
    decoder = _DummyDecoder(model)

    with (
        patch("torch.cuda.is_available", return_value=True),
        patch("torch.cuda.is_bf16_supported", return_value=True),
        patch("torch.cuda.empty_cache") as empty_cache,
    ):
        assert decoder.offload_to_cpu() is True
        empty_cache.reset_mock()

        def fail_on_joint(*, device=None, dtype=None):
            if device is not None and device.type == "cuda":
                raise RuntimeError("CUDA out of memory")
            return _RecordingSubmodule.to(model.joint, device=device, dtype=dtype)

        model.joint.to = fail_on_joint  # ty: ignore[invalid-assignment]  # reason: 復帰途中失敗の再現用差し替え。

        with pytest.raises(RuntimeError, match="CUDA out of memory"):
            decoder.ensure_on_cuda()

        assert decoder.is_offloaded_to_cpu is True
        assert model.encoder.device.type == "cpu"
        assert model.decoder.device.type == "cpu"
        assert empty_cache.call_count == 1

        # 失敗後に再試行できること（次要求で整合したCUDA配置へ復帰）
        model.joint.to = lambda *, device=None, dtype=None: _RecordingSubmodule.to(  # ty: ignore[invalid-assignment]  # reason: テスト用に正常実装へ戻す。
            model.joint, device=device, dtype=dtype
        )
        assert decoder.ensure_on_cuda() is True
        assert decoder.is_offloaded_to_cpu is False
        assert model.joint.device == torch.device("cuda:0")


def test_nemo_decoder_int8_offload_oom_and_retry_never_requantizes() -> None:
    model = _FakeModel()
    decoder = _DummyDecoder(model)
    decoder.precision = "int8"

    with (
        patch("torch.cuda.is_available", return_value=True),
        patch("torch.cuda.is_bf16_supported", return_value=True),
        patch("torch.cuda.empty_cache"),
        patch(
            "speech_recognizer_nemo.nemo_precision.quantize_encoder_int8_layerwise"
        ) as quantize_mock,
    ):
        assert decoder.offload_to_cpu() is True
        assert decoder.is_offloaded_to_cpu is True

        def fail_joint_cuda(*, device=None, dtype=None):
            if device is not None and device.type == "cuda":
                raise RuntimeError("CUDA OOM")
            return _RecordingSubmodule.to(model.joint, device=device, dtype=dtype)

        model.joint.to = fail_joint_cuda  # ty: ignore[invalid-assignment]  # reason: INT8復帰途中OOMの再現用。
        with pytest.raises(RuntimeError, match="CUDA OOM"):
            decoder.ensure_on_cuda()
        assert decoder.is_offloaded_to_cpu is True
        quantize_mock.assert_not_called()

        model.joint.to = lambda *, device=None, dtype=None: _RecordingSubmodule.to(  # ty: ignore[invalid-assignment]  # reason: 再試行の正常復帰を検証するため元へ戻す。
            model.joint, device=device, dtype=dtype
        )
        assert decoder.ensure_on_cuda() is True
        assert decoder.is_offloaded_to_cpu is False
        assert model.encoder.device == torch.device("cuda:0")
        assert model.joint.device == torch.device("cuda:0")
        assert model.ctc_decoder.device == torch.device("cpu")
        quantize_mock.assert_not_called()


def test_nemo_decoder_partial_offload_failure_still_recovers_on_next_restore() -> None:
    model = _FakeModel()
    decoder = _DummyDecoder(model)

    def fail_decoder_to_cpu(*, device=None, dtype=None):
        if device is not None and device.type == "cpu":
            raise MemoryError("host RAM exhausted")
        return _RecordingSubmodule.to(model.decoder, device=device, dtype=dtype)

    model.decoder.to = fail_decoder_to_cpu  # ty: ignore[invalid-assignment]  # reason: 途中失敗の再現用差し替え。

    with (
        patch("torch.cuda.is_available", return_value=True),
        patch("torch.cuda.is_bf16_supported", return_value=True),
        patch("torch.cuda.empty_cache") as empty_cache,
    ):
        with pytest.raises(MemoryError, match="host RAM exhausted"):
            decoder.offload_to_cpu()
        # 途中失敗しても要復帰状態になり、キャッシュ解放も走る
        assert decoder.is_offloaded_to_cpu is True
        assert model.encoder.device.type == "cpu"
        assert empty_cache.call_count == 1

        # 次の ensure_on_cuda() で全サブモジュールがCUDAへ修復される
        assert decoder.ensure_on_cuda() is True
        assert decoder.is_offloaded_to_cpu is False
        assert model.encoder.device == torch.device("cuda:0")
        assert model.decoder.device == torch.device("cuda:0")
        assert model.joint.device == torch.device("cuda:0")
        assert model.ctc_decoder.device == torch.device("cpu")


def test_nemo_decoder_rollback_continues_remaining_modules_after_submodule_error() -> (
    None
):
    model = _FakeModel()
    decoder = _DummyDecoder(model)

    with (
        patch("torch.cuda.is_available", return_value=True),
        patch("torch.cuda.is_bf16_supported", return_value=True),
        patch("torch.cuda.empty_cache") as empty_cache,
    ):
        assert decoder.offload_to_cpu() is True
        empty_cache.reset_mock()

        def fail_encoder_on_cpu_rollback(*, device=None, dtype=None):
            if device is not None and device.type == "cpu":
                raise RuntimeError("encoder rollback failed")
            return _RecordingSubmodule.to(model.encoder, device=device, dtype=dtype)

        def fail_joint_on_cuda(*, device=None, dtype=None):
            if device is not None and device.type == "cuda":
                raise RuntimeError("joint CUDA OOM")
            return _RecordingSubmodule.to(model.joint, device=device, dtype=dtype)

        model.encoder.to = fail_encoder_on_cpu_rollback  # ty: ignore[invalid-assignment]  # reason: ロールバック失敗の再現用。
        model.joint.to = fail_joint_on_cuda  # ty: ignore[invalid-assignment]  # reason: 復帰途中失敗の再現用。

        with pytest.raises(RuntimeError, match="joint CUDA OOM"):
            decoder.ensure_on_cuda()

        # encoder のロールバックが失敗しても後続の decoder と empty_cache は実行される
        assert decoder.is_offloaded_to_cpu is True
        assert model.decoder.device.type == "cpu"
        assert empty_cache.call_count == 1


class _StubDecoder:
    def __init__(self) -> None:
        self.precision = "bf16"
        self.offloaded = False
        self.offload_threads: list[int] = []
        self.restore_threads: list[int] = []
        self.encode_threads: list[int] = []
        self.offload_event = Event()
        self.restore_event = Event()

    @property
    def is_offloaded_to_cpu(self) -> bool:
        return self.offloaded

    def offload_to_cpu(self) -> bool:
        if self.offloaded:
            return False
        self.offloaded = True
        self.offload_threads.append(threading.get_ident())
        self.offload_event.set()
        return True

    def ensure_on_cuda(self) -> bool:
        if not self.offloaded:
            return False
        self.offloaded = False
        self.restore_threads.append(threading.get_ident())
        self.restore_event.set()
        return True

    def encode(self, audio: np.ndarray):
        assert self.offloaded is False
        self.encode_threads.append(threading.get_ident())
        return (torch.zeros((1, 1)), torch.tensor([1]))

    def decode_with_score(self, encoded):
        return [("テスト応答", None)]


class _StubWorker(ConfirmedRecognitionWorker):
    def __init__(self, s2t: _StubDecoder) -> None:
        self.s2t = s2t  # ty: ignore[invalid-assignment]  # reason: テスト用スタブデコーダを注入する。
        self.logger = logging.getLogger("sincro.test.IdleOffloadWorker")
        self.log_conversation = False
        self.proper_noun_dictionary = ProperNounDictionary.empty()
        self.post_processor = RecognizerPostProcessor(self.proper_noun_dictionary)
        self.context_biasing_config = ProperNounContextBiasingConfig(
            enabled=False, beam_size=4
        )
        self.nbest_reranking_config = ProperNounNbestRerankingConfig(
            enabled=False, beam_size=4
        )
        self.partial_config = PartialRecognitionConfig(mode="gpu")


def test_execution_offloads_on_idle_restores_on_request_and_keeps_statuses_200(
    caplog: pytest.LogCaptureFixture,
) -> None:
    s2t = _StubDecoder()
    worker_thread_id: list[int] = []

    def create_worker() -> _StubWorker:
        worker_thread_id.append(threading.get_ident())
        return _StubWorker(s2t)

    async def run() -> None:
        execution = RecognizerExecution(
            create_worker,
            idle_timeout_seconds=0.08,
            on_idle=lambda w: (
                w.offload_to_cpu() if isinstance(w, _StubWorker) else None
            ),
        )
        try:
            app = create_recognizer_app(execution, "SpeechRecognizer")
            client = TestClient(app)

            # 起動後のアイドル経過で自動退避されること
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            assert s2t.offloaded is True
            assert s2t.offload_threads == worker_thread_id

            # 退避中でも /statuses は HTTP 200 を返す
            resp = client.get("/api/v1/SpeechRecognizer/statuses")
            assert resp.status_code == 200

            # 次要求で単一推論スレッド上に自動復帰し正常認識すること
            s2t.offload_event.clear()
            session = execution.new_session()
            result = await execution.recognize(session, make_request(sequence_id=1))
            session.close()
            assert result.result == [("テスト応答", None)]
            assert s2t.offloaded is False
            assert s2t.restore_threads == worker_thread_id
            assert s2t.encode_threads == worker_thread_id

            # 再びアイドル経過で再退避されること
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            assert s2t.offloaded is True
        finally:
            execution.close()

    with caplog.at_level(logging.INFO, logger="sincro.test.IdleOffloadWorker"):
        asyncio.run(run())

    offload_logs = [
        record.msg
        for record in caplog.records
        if isinstance(record.msg, dict)
        and record.msg.get("event") == "recognizer_model_offload"
    ]
    actions = [entry["action"] for entry in offload_logs]
    assert actions == ["offload_to_cpu", "restore_to_cuda", "offload_to_cpu"]
    for entry in offload_logs:
        assert entry["outcome"] == "success"
        assert "text" not in entry
        assert "voice" not in entry


def test_active_requests_extend_idle_timer() -> None:
    s2t = _StubDecoder()

    async def run() -> None:
        execution = RecognizerExecution(
            lambda: _StubWorker(s2t),
            idle_timeout_seconds=0.15,
            on_idle=lambda w: (
                w.offload_to_cpu() if isinstance(w, _StubWorker) else None
            ),
        )
        try:
            session = execution.new_session()
            for seq in (1, 2, 3):
                await asyncio.sleep(0.08)
                await execution.recognize(session, make_request(sequence_id=seq))
                assert s2t.offloaded is False
            session.close()
            # 要求が途絶えた後だけ退避が発火する
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            assert s2t.offloaded is True
        finally:
            execution.close()

    asyncio.run(run())


def test_zero_idle_timeout_disables_offload() -> None:
    s2t = _StubDecoder()
    execution = RecognizerExecution(
        lambda: _StubWorker(s2t),
        idle_timeout_seconds=0,
        on_idle=lambda w: w.offload_to_cpu() if isinstance(w, _StubWorker) else None,
    )
    try:
        time.sleep(0.1)
        assert s2t.offloaded is False
        assert s2t.offload_threads == []
    finally:
        execution.close()


def test_close_while_offloaded_cancels_timer_cleanly() -> None:
    s2t = _StubDecoder()
    execution = RecognizerExecution(
        lambda: _StubWorker(s2t),
        idle_timeout_seconds=0.05,
        on_idle=lambda w: w.offload_to_cpu() if isinstance(w, _StubWorker) else None,
    )
    assert s2t.offload_event.wait(2.0)
    assert s2t.offloaded is True
    execution.close()
    assert execution.worker is None


def test_long_inference_suppresses_idle_offload_until_complete() -> None:
    s2t = _StubDecoder()
    started = Event()
    release = Event()

    orig_encode = s2t.encode

    def blocking_encode(audio: np.ndarray):
        started.set()
        release.wait(timeout=5.0)
        return orig_encode(audio)

    s2t.encode = blocking_encode  # ty: ignore[invalid-assignment]  # reason: 推論中ブロックの再現用。

    async def run() -> None:
        execution = RecognizerExecution(
            lambda: _StubWorker(s2t),
            idle_timeout_seconds=0.05,
            on_idle=lambda w: (
                w.offload_to_cpu() if isinstance(w, _StubWorker) else None
            ),
        )
        try:
            session = execution.new_session()
            task = asyncio.create_task(
                execution.recognize(session, make_request(sequence_id=1))
            )
            await asyncio.to_thread(started.wait, 2.0)
            # タイムアウト(0.05s)より長く推論していても、推論中は退避されない
            await asyncio.sleep(0.15)
            assert s2t.offloaded is False
            release.set()
            await task
            session.close()
            # 推論完了後に初めてアイドル退避が発火する
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            assert s2t.offloaded is True
        finally:
            execution.close()

    asyncio.run(run())


def test_close_waits_for_in_progress_offload_without_deadlock() -> None:
    s2t = _StubDecoder()
    offload_started = Event()
    offload_release = Event()

    orig_offload = s2t.offload_to_cpu

    def blocking_offload() -> bool:
        offload_started.set()
        offload_release.wait(timeout=5.0)
        return orig_offload()

    s2t.offload_to_cpu = blocking_offload  # ty: ignore[invalid-assignment]  # reason: 退避中終了の再現用。

    execution = RecognizerExecution(
        lambda: _StubWorker(s2t),
        idle_timeout_seconds=0.03,
        on_idle=lambda w: w.offload_to_cpu() if isinstance(w, _StubWorker) else None,
    )
    assert offload_started.wait(2.0)
    close_done = Event()

    def do_close() -> None:
        execution.close()
        close_done.set()

    closer = threading.Thread(target=do_close)
    closer.start()
    time.sleep(0.05)
    # 退避処理が終わるまで close() は待機し、モデル参照を先に壊さない
    assert not close_done.is_set()
    offload_release.set()
    closer.join(timeout=5.0)
    assert close_done.is_set()
    assert execution.worker is None
    assert s2t.offloaded is True


def test_repeated_requests_do_not_accumulate_cancelled_timers() -> None:
    s2t = _StubDecoder()

    async def run() -> None:
        execution = RecognizerExecution(
            lambda: _StubWorker(s2t),
            idle_timeout_seconds=10.0,
            on_idle=lambda w: (
                w.offload_to_cpu() if isinstance(w, _StubWorker) else None
            ),
        )
        try:
            session = execution.new_session()
            for seq in range(1, 41):
                await execution.recognize(session, make_request(sequence_id=seq))
            session.close()
            # 終了済みキャンセルタイマーは都度回収され、リクエスト数に比例して蓄積しない
            await asyncio.sleep(0.05)
            # 追加の1回で古いタイマーが掃除された後の残数を確認する
            session2 = execution.new_session()
            await execution.recognize(session2, make_request(sequence_id=41))
            session2.close()
            assert execution.active_idle_timer_count <= 2
        finally:
            execution.close()
        assert execution.active_idle_timer_count == 0

    asyncio.run(run())


class _SimpleCpuSession:
    def recognize(self, request: SpeechExtractorResult):
        from sincro_models import SpeechRecognizerResult

        return (
            SpeechRecognizerResult(
                session_id=request.session_id,
                speech_id=request.speech_id,
                sequence_id=request.sequence_id,
                start_at=request.start_at,
                confirmed=False,
                result=[(f"cpu-partial-{request.sequence_id}", None)],
            ),
            None,
        )

    def close(self) -> None:
        pass


def test_cpu_partial_prewarms_offloaded_gpu_and_rearms_idle_timer() -> None:
    s2t = _StubDecoder()
    worker_thread_id: list[int] = []
    execution_ref: list[RecognizerExecution] = []

    def trigger_prewarm() -> None:
        if execution_ref and getattr(
            execution_ref[0].worker, "is_offloaded_to_cpu", False
        ):
            execution_ref[0].schedule_prewarm()

    def create_worker() -> _StubWorker:
        worker_thread_id.append(threading.get_ident())
        worker = _StubWorker(s2t)
        worker.partial_config = PartialRecognitionConfig(
            mode="cpu",
            create_cpu_session=_SimpleCpuSession,
            on_cpu_partial_start=trigger_prewarm,
        )
        return worker

    async def run() -> None:
        execution = RecognizerExecution(
            create_worker,
            idle_timeout_seconds=0.1,
            on_idle=lambda w: (
                w.offload_to_cpu() if isinstance(w, _StubWorker) else None
            ),
            on_prewarm=lambda w: (
                w.prewarm_on_cuda() if isinstance(w, _StubWorker) else None
            ),
        )
        execution_ref.append(execution)
        try:
            # 起動後のアイドルでCPUへ退避される
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            assert s2t.offloaded is True

            # 1回目のCPU暫定はGPU未復帰のまま高速に返却され、直後に非同期先読み復帰が走る
            s2t.restore_event.clear()
            session = execution.new_session()
            partial_res = await execution.recognize(
                session, make_request(sequence_id=1, confirmed=False)
            )
            assert partial_res.result == [("cpu-partial-1", None)]

            assert await asyncio.to_thread(s2t.restore_event.wait, 2.0)
            assert s2t.offloaded is False
            assert s2t.restore_threads == worker_thread_id

            # 確定到着時には既にGPU復帰済みなので追加のrestoreなしで即時認識する
            final_res = await execution.recognize(
                session, make_request(sequence_id=2, confirmed=True)
            )
            assert final_res.result == [("テスト応答", None)]
            assert len(s2t.restore_threads) == 1
            session.close()

            # 再度アイドルで退避 -> 先読み復帰だけで発話が来ない場合も再退避されること
            s2t.offload_event.clear()
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            assert s2t.offloaded is True

            s2t.restore_event.clear()
            s2t.offload_event.clear()
            assert execution.schedule_prewarm() is True
            assert await asyncio.to_thread(s2t.restore_event.wait, 2.0)
            assert s2t.offloaded is False
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            assert s2t.offloaded is True
        finally:
            execution.close()

    asyncio.run(run())


def test_schedule_prewarm_deduplicates_and_respects_close() -> None:
    s2t = _StubDecoder()
    started = Event()
    release = Event()

    orig_ensure = s2t.ensure_on_cuda

    def blocking_ensure() -> bool:
        started.set()
        release.wait(timeout=5.0)
        return orig_ensure()

    s2t.ensure_on_cuda = blocking_ensure

    execution = RecognizerExecution(
        lambda: _StubWorker(s2t),
        idle_timeout_seconds=0.05,
        on_idle=lambda w: w.offload_to_cpu() if isinstance(w, _StubWorker) else None,
        on_prewarm=lambda w: (
            w.prewarm_on_cuda() if isinstance(w, _StubWorker) else None
        ),
    )
    assert s2t.offload_event.wait(2.0)
    assert execution.schedule_prewarm() is True
    assert started.wait(2.0)
    # 実行中の重複投入はFalseで抑止される
    assert execution.schedule_prewarm() is False

    close_done = Event()

    def do_close() -> None:
        execution.close()
        close_done.set()

    closer = threading.Thread(target=do_close)
    closer.start()
    time.sleep(0.05)
    assert not close_done.is_set()
    release.set()
    closer.join(timeout=5.0)
    assert close_done.is_set()
    assert execution.schedule_prewarm() is False


def test_first_cpu_partial_returns_before_blocked_prewarm_and_failed_prewarm_rearms_idle() -> (
    None
):
    s2t = _StubDecoder()
    prewarm_started = Event()
    prewarm_release = Event()
    fail_once = [True]

    orig_ensure = s2t.ensure_on_cuda

    def controlled_ensure() -> bool:
        prewarm_started.set()
        prewarm_release.wait(timeout=5.0)
        if fail_once[0]:
            fail_once[0] = False
            raise RuntimeError("transient CUDA restore failure")
        return orig_ensure()

    s2t.ensure_on_cuda = controlled_ensure
    execution_ref: list[RecognizerExecution] = []

    def trigger_prewarm() -> None:
        if execution_ref and getattr(
            execution_ref[0].worker, "is_offloaded_to_cpu", False
        ):
            execution_ref[0].schedule_prewarm()

    def create_worker() -> _StubWorker:
        worker = _StubWorker(s2t)
        worker.partial_config = PartialRecognitionConfig(
            mode="cpu",
            create_cpu_session=_SimpleCpuSession,
            on_cpu_partial_start=trigger_prewarm,
        )
        return worker

    async def run() -> None:
        execution = RecognizerExecution(
            create_worker,
            idle_timeout_seconds=0.08,
            on_idle=lambda w: (
                w.offload_to_cpu() if isinstance(w, _StubWorker) else None
            ),
            on_prewarm=lambda w: (
                w.prewarm_on_cuda() if isinstance(w, _StubWorker) else None
            ),
        )
        execution_ref.append(execution)
        try:
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            session = execution.new_session()
            # 1回目のCPU暫定はGPU先読み復帰が完了する前でもブロックされずに返却される
            first = await execution.recognize(
                session, make_request(sequence_id=1, confirmed=False)
            )
            assert first.result == [("cpu-partial-1", None)]
            assert await asyncio.to_thread(prewarm_started.wait, 2.0)
            assert s2t.offloaded is True

            # 先読み失敗後もロックやタイマーが壊れず、次回先読みと再退避が正常動作する
            prewarm_release.set()
            await asyncio.sleep(0.05)
            assert s2t.offloaded is True

            s2t.restore_event.clear()
            s2t.offload_event.clear()
            assert execution.schedule_prewarm() is True
            assert await asyncio.to_thread(s2t.restore_event.wait, 2.0)
            assert s2t.offloaded is False
            assert await asyncio.to_thread(s2t.offload_event.wait, 2.0)
            assert s2t.offloaded is True
            session.close()
        finally:
            execution.close()

    asyncio.run(run())


def test_http_prewarm_and_offload_endpoints_respect_active_sessions_and_idle_config() -> (
    None
):
    s2t = _StubDecoder()
    execution = RecognizerExecution(
        lambda: _StubWorker(s2t),
        idle_timeout_seconds=60.0,
        on_idle=lambda w: w.offload_to_cpu() if isinstance(w, _StubWorker) else None,
        on_prewarm=lambda w: (
            w.prewarm_on_cuda() if isinstance(w, _StubWorker) else None
        ),
    )
    try:
        app = create_recognizer_app(execution, "SpeechRecognizer")
        client = TestClient(app)

        # 接続0件・非稼働時はPOST /offloadで即時退避が受理される
        resp_offload = client.post("/api/v1/SpeechRecognizer/offload")
        assert resp_offload.status_code == 200
        assert resp_offload.json() == {
            "worker_type": "SpeechRecognizer",
            "action": "offload",
            "status": "accepted",
        }
        assert s2t.offload_event.wait(2.0)
        assert s2t.offloaded is True

        # 退避状態からPOST /prewarmで復帰が受理される
        s2t.restore_event.clear()
        resp_prewarm = client.post("/api/v1/SpeechRecognizer/prewarm")
        assert resp_prewarm.status_code == 200
        assert resp_prewarm.json() == {
            "worker_type": "SpeechRecognizer",
            "action": "prewarm",
            "status": "accepted",
        }
        assert s2t.restore_event.wait(2.0)
        assert s2t.offloaded is False

        # WebSocket接続中はPOST /offloadがbusyを返し退避しない
        s2t.offload_event.clear()
        with client.websocket_connect("/api/v1/SpeechRecognizer/recognize"):
            resp_busy = client.post("/api/v1/SpeechRecognizer/offload")
            assert resp_busy.status_code == 200
            assert resp_busy.json() == {
                "worker_type": "SpeechRecognizer",
                "action": "offload",
                "status": "busy",
            }
            assert s2t.offloaded is False
    finally:
        execution.close()


def test_http_offload_returns_noop_when_idle_offload_disabled_or_unsupported() -> None:
    s2t = _StubDecoder()
    execution = RecognizerExecution(
        lambda: _StubWorker(s2t),
        idle_timeout_seconds=0,
        on_idle=lambda w: w.offload_to_cpu() if isinstance(w, _StubWorker) else None,
    )
    try:
        app = create_recognizer_app(execution, "SpeechRecognizerCPU")
        client = TestClient(app)
        assert client.post("/api/v1/SpeechRecognizerCPU/offload").json() == {
            "worker_type": "SpeechRecognizerCPU",
            "action": "offload",
            "status": "noop",
        }
        assert client.post("/api/v1/SpeechRecognizerCPU/prewarm").json() == {
            "worker_type": "SpeechRecognizerCPU",
            "action": "prewarm",
            "status": "noop",
        }
        assert s2t.offloaded is False
    finally:
        execution.close()


def test_schedule_idle_offload_now_deduplicates_while_running() -> None:
    s2t = _StubDecoder()
    started = Event()
    release = Event()
    orig_offload = s2t.offload_to_cpu

    def blocking_offload() -> bool:
        started.set()
        release.wait(timeout=5.0)
        return orig_offload()

    s2t.offload_to_cpu = blocking_offload

    execution = RecognizerExecution(
        lambda: _StubWorker(s2t),
        idle_timeout_seconds=60.0,
        on_idle=lambda w: w.offload_to_cpu() if isinstance(w, _StubWorker) else None,
    )
    try:
        assert execution.schedule_idle_offload_now() == "accepted"
        assert started.wait(2.0)
        # 実行中の重複投入はキューを肥大させず noop を返す
        assert execution.schedule_idle_offload_now() == "noop"
        release.set()
        assert s2t.offload_event.wait(2.0)
    finally:
        execution.close()


def test_worker_releases_cpu_model_on_execution_shutdown() -> None:
    released = Event()

    def create_worker() -> _StubWorker:
        worker = _StubWorker(_StubDecoder())
        owner_thread = threading.get_ident()

        def close_cpu_model() -> None:
            assert threading.get_ident() == owner_thread
            released.set()

        worker.partial_config = PartialRecognitionConfig(
            mode="cpu",
            create_cpu_session=worker.new_session,
            close_cpu_model=close_cpu_model,
        )
        return worker

    execution = RecognizerExecution(create_worker)
    execution.close()
    assert released.is_set()
