"""確定時テール遅延削減（スナップショット再利用・末尾無音トリミング・3モード両立・解放保証）を検証する。"""

import logging
from pathlib import Path

import numpy as np
import pytest
import torch
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor
from speech_recognizer_nemo.confirmed_recognition import (
    ConfirmedRecognitionWorker,
    ProperNounContextBiasingConfig,
    ProperNounNbestRerankingConfig,
)
from speech_recognizer_nemo.confirmed_tail_cache import (
    is_silence_only,
    trim_excess_trailing_silence,
)
from speech_recognizer_nemo.nemo_decoder import DecodingOverride
from speech_recognizer_nemo.partial_session import (
    PartialRecognitionConfig,
    PartialRecognitionSession,
)


def _speech_pcm(samples: int = 8000, amplitude: int = 2000) -> np.ndarray:
    return np.full(samples, amplitude, dtype=np.int16)


def _silence_pcm(samples: int = 16000, amplitude: int = 0) -> np.ndarray:
    return np.full(samples, amplitude, dtype=np.int16)


class _StubDecoder:
    def __init__(
        self,
        *,
        text_by_len: dict[int, str] | None = None,
        redecode_text: str | None = None,
        fail_on_redecode: bool = False,
    ) -> None:
        self.text_by_len = text_by_len or {}
        self.redecode_text = redecode_text
        self.fail_on_redecode = fail_on_redecode
        self.encode_calls: list[int] = []
        self.decode_calls = 0
        self.redecode_calls = 0
        self.cuda_device = None
        self.precision = "bf16"
        self.is_offloaded_to_cpu = False
        self.ensure_calls = 0

    def ensure_on_cuda(self) -> bool:
        self.ensure_calls += 1
        if self.is_offloaded_to_cpu:
            self.is_offloaded_to_cpu = False
            return True
        return False

    def encode(self, audio: np.ndarray) -> tuple[torch.Tensor, torch.Tensor]:
        length = int(audio.size)
        self.encode_calls.append(length)
        return (
            torch.tensor([[float(length)]], dtype=torch.float32),
            torch.tensor([length], dtype=torch.int64),
        )

    def decode_with_score(
        self, encoded: tuple[torch.Tensor, torch.Tensor]
    ) -> list[tuple[str, float]]:
        self.decode_calls += 1
        length = int(encoded[1][0].item())
        text = self.text_by_len.get(length, f"len-{length}")
        return [(text, -1.0)]

    def decode_candidates(
        self,
        encoded: tuple[torch.Tensor, torch.Tensor],
        override: DecodingOverride | None = None,
    ) -> list[tuple[str, float]]:
        self.redecode_calls += 1
        if self.fail_on_redecode:
            raise RuntimeError("redecode failed")
        if self.redecode_text is not None:
            return [(self.redecode_text, -0.5)]
        return self.decode_with_score(encoded)


class _StubConfirmedWorker(ConfirmedRecognitionWorker):
    def __init__(
        self,
        decoder: _StubDecoder,
        *,
        dictionary: ProperNounDictionary | None = None,
        context_biasing: ProperNounContextBiasingConfig | None = None,
        nbest: ProperNounNbestRerankingConfig | None = None,
        partial_config: PartialRecognitionConfig | None = None,
    ) -> None:
        self.s2t = decoder  # type: ignore[assignment]  # reason: 単体テスト用の最小スタブを注入する。
        self.logger = logging.getLogger("test.confirmed_tail")
        self.log_conversation = False
        self.proper_noun_dictionary = dictionary or ProperNounDictionary.empty()
        self.post_processor = RecognizerPostProcessor(self.proper_noun_dictionary)
        self.context_biasing_config = (
            context_biasing
            if context_biasing is not None
            else ProperNounContextBiasingConfig(enabled=False, beam_size=4)
        )
        self.nbest_reranking_config = (
            nbest
            if nbest is not None
            else ProperNounNbestRerankingConfig(enabled=False, beam_size=4)
        )
        self.partial_config = partial_config or PartialRecognitionConfig()


def _make_request(
    voice: np.ndarray,
    *,
    speech_id: int = 1,
    sequence_id: int = 1,
    confirmed: bool = False,
) -> SpeechExtractorResult:
    return SpeechExtractorResult(
        session_id="tail-session",
        speech_id=speech_id,
        sequence_id=sequence_id,
        start_at=1.0,
        confirmed=confirmed,
        voice=voice,
    )


def test_silence_detection_and_trailing_trim_preserve_weak_speech() -> None:
    assert is_silence_only(np.empty(0, dtype=np.int16))
    assert is_silence_only(_silence_pcm(1600, amplitude=0))
    assert is_silence_only(_silence_pcm(1600, amplitude=32))
    # 語尾の弱い有音（peak=380）は必ず有音と判定し、誤再利用・語尾欠落を防ぐ。
    assert not is_silence_only(_silence_pcm(1600, amplitude=380))

    # 有音 0.5s + 末尾無音 1.5s -> 0.3s 安全マージンを残して 1.2s 分トリミング。
    speech = _speech_pcm(8000)
    full = np.concatenate((speech, _silence_pcm(24000)))
    trimmed, removed = trim_excess_trailing_silence(full)
    assert removed == 19200
    assert trimmed.size == 8000 + 4800
    np.testing.assert_array_equal(trimmed[:8000], speech)
    # 元の配列は破壊しない。
    assert full.size == 32000

    # 短い末尾無音（0.4s）は 200ms 以上削れないためトリミングしない。
    short = np.concatenate((speech, _silence_pcm(6400)))
    unchanged, removed_short = trim_excess_trailing_silence(short)
    assert removed_short == 0
    assert unchanged.size == short.size


def test_gpu_mode_reuses_snapshot_on_silence_only_confirmation_and_invalidates_on_speech() -> (
    None
):
    speech1 = _speech_pcm(8000, amplitude=1500)
    speech2 = np.concatenate((speech1, _speech_pcm(3200, amplitude=1200)))
    decoder = _StubDecoder(
        text_by_len={
            8000: "こんにちは",
            11200 + 4800: "こんにちは世界",
        }
    )
    worker = _StubConfirmedWorker(
        decoder, partial_config=PartialRecognitionConfig(mode="gpu")
    )
    session = worker.new_session()
    assert isinstance(session, PartialRecognitionSession)

    # 1発話目: GPU 暫定 -> 無音のみ追加して確定 -> 再エンコード0回で昇格。
    partial_res, _ = session.recognize(
        _make_request(speech1, speech_id=1, sequence_id=1)
    )
    assert partial_res.result == [("こんにちは", -1.0)]
    assert decoder.encode_calls == [8000]

    confirmed_audio = np.concatenate((speech1, _silence_pcm(16000)))
    confirmed_res, trace = session.recognize(
        _make_request(confirmed_audio, speech_id=1, sequence_id=2, confirmed=True)
    )
    assert confirmed_res.result == [("こんにちは", -1.0)]
    assert trace is None
    assert decoder.encode_calls == [8000]
    assert session.consume_execution_diagnostics() == {
        "confirmed_reuse": "reused",
        "preconfirmed": False,
        "trimmed_samples": 0,
    }
    # 確定後にスナップショットは解放される。
    assert session._tail_snapshot is None  # noqa: SLF001  # reason: 確定後の参照解放を直接確認する。

    # 2発話目: GPU 暫定の後に発話再開（新有音追加）-> キャッシュ無効化され通常確定認識を実行。
    session.recognize(_make_request(speech1, speech_id=2, sequence_id=3))
    resumed_confirmed = np.concatenate((speech2, _silence_pcm(16000)))
    resumed_res, _ = session.recognize(
        _make_request(resumed_confirmed, speech_id=2, sequence_id=4, confirmed=True)
    )
    assert resumed_res.result == [("こんにちは世界", -1.0)]
    assert len(decoder.encode_calls) == 3
    # 末尾の過剰無音 16000 のうち 11200 サンプルがトリミングされ、入力長は 11200 + 4800 = 16000 となる。
    assert decoder.encode_calls[-1] == 11200 + 4800
    assert session.consume_execution_diagnostics()["confirmed_reuse"] == "trimmed"


def test_throttled_preconfirm_promotes_on_silence_confirmation_and_releases_on_close() -> (
    None
):
    now = [0.0]
    speech1 = _speech_pcm(4000, amplitude=1500)
    speech2 = np.concatenate((speech1, _speech_pcm(4000, amplitude=1800)))
    decoder = _StubDecoder(text_by_len={4000: "こんに", 8000: "こんにちは"})
    worker = _StubConfirmedWorker(
        decoder,
        partial_config=PartialRecognitionConfig(mode="throttled", min_interval_ms=600),
    )
    session = PartialRecognitionSession(
        worker, worker.partial_config, clock=lambda: now[0]
    )

    # 初回暫定は GPU 実行。
    session.recognize(_make_request(speech1, speech_id=1, sequence_id=1))
    assert decoder.encode_calls == [4000]
    assert not session.needs_preconfirm(1, 4000)

    # 200ms 後の暫定はスロットルでスキップされ、未認識末尾があるため先行認識対象になる。
    now[0] = 0.2
    throttled_res, _ = session.recognize(
        _make_request(speech2, speech_id=1, sequence_id=2)
    )
    assert throttled_res.result == [("こんに", -1.0)]
    assert decoder.encode_calls == [4000]
    assert session.needs_preconfirm(1, 8000)

    # 休止入り先行認識が1回実行され、スナップショットが 8000 サンプルへ更新される。
    assert session.preconfirm(_make_request(speech2, speech_id=1, sequence_id=2))
    assert decoder.encode_calls == [4000, 8000]
    assert session.consume_execution_diagnostics()["preconfirmed"] is True
    # 同じサンプル長では二重実行しない。
    assert not session.needs_preconfirm(1, 8000)
    assert not session.preconfirm(_make_request(speech2, speech_id=1, sequence_id=2))

    # 無音のみ追加して確定 -> 再エンコード0回で先行認識結果を昇格。
    confirmed_res, _ = session.recognize(
        _make_request(
            np.concatenate((speech2, _silence_pcm(16000))),
            speech_id=1,
            sequence_id=3,
            confirmed=True,
        )
    )
    assert confirmed_res.result == [("こんにちは", -1.0)]
    assert decoder.encode_calls == [4000, 8000]
    assert session.consume_execution_diagnostics() == {
        "confirmed_reuse": "reused",
        "preconfirmed": True,
        "trimmed_samples": 0,
    }

    # 切断時は保持中のスナップショットを即解放し、以後の認識を拒否する。
    session.recognize(_make_request(speech1, speech_id=2, sequence_id=4))
    assert session._tail_snapshot is not None  # noqa: SLF001  # reason: 切断前のスナップショット生成を確認する。
    session.close()
    assert session._tail_snapshot is None  # noqa: SLF001  # reason: 切断後の解放を直接確認する。
    with pytest.raises(RuntimeError, match="closed"):
        session.recognize(_make_request(speech1, speech_id=2, sequence_id=5))


def test_reused_snapshot_preserves_context_biasing_and_uses_cpu_encoded_cache(
    tmp_path: Path,
) -> None:
    dict_path = tmp_path / "proper_nouns.csv"
    dict_path.write_text(
        "surface,yomi,aliases,priority,enabled\n"
        "藍沢,アイザワ,,10,true\n"
        "相沢,アイザワ,,10,true\n",
        encoding="utf-8",
    )
    dictionary = ProperNounDictionary.load_from_csv(dict_path)
    speech = _speech_pcm(8000, amplitude=1500)
    decoder = _StubDecoder(
        text_by_len={8000: "あいざわです"},
        redecode_text="藍沢です",
    )
    worker = _StubConfirmedWorker(
        decoder,
        dictionary=dictionary,
        context_biasing=ProperNounContextBiasingConfig(enabled=True, beam_size=4),
        partial_config=PartialRecognitionConfig(mode="gpu"),
    )
    session = worker.new_session()
    assert isinstance(session, PartialRecognitionSession)

    session.recognize(_make_request(speech, speech_id=1, sequence_id=1))
    snapshot = session._tail_snapshot  # noqa: SLF001  # reason: CPU テンソルへの切り離しを確認する。
    assert snapshot is not None
    assert snapshot.encoded_cpu is not None
    assert all(
        isinstance(t, torch.Tensor) and t.device.type == "cpu"
        for t in snapshot.encoded_cpu
    )

    # 無音のみ追加して確定 -> 再エンコード0回で CPU 退避エンコードを再利用し文脈補強を実行。
    confirmed_res, trace = session.recognize(
        _make_request(
            np.concatenate((speech, _silence_pcm(12000))),
            speech_id=1,
            sequence_id=2,
            confirmed=True,
        )
    )
    assert decoder.encode_calls == [8000]
    assert decoder.redecode_calls == 1
    assert confirmed_res.result == [("藍沢です", -0.5)]
    assert trace is not None
    assert trace["decode_path"] == "context_biasing"
    assert (
        session.consume_execution_diagnostics()["confirmed_reuse"] == "reused_redecode"
    )


def test_cpu_partial_mode_keeps_zero_gpu_during_speech_and_trims_on_confirm() -> None:
    class _StubCpuSession:
        def __init__(self) -> None:
            self.calls = 0
            self.closed = False

        def recognize(
            self, request: SpeechExtractorResult
        ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
            self.calls += 1
            return (
                SpeechRecognizerResult(
                    session_id=request.session_id,
                    speech_id=request.speech_id,
                    sequence_id=request.sequence_id,
                    start_at=request.start_at,
                    confirmed=False,
                    result=[("暫定", None)],
                ),
                None,
            )

        def close(self) -> None:
            self.closed = True

    cpu_sessions: list[_StubCpuSession] = []
    prewarm_calls = 0

    def _on_prewarm() -> None:
        nonlocal prewarm_calls
        prewarm_calls += 1

    def _create_cpu() -> _StubCpuSession:
        s = _StubCpuSession()
        cpu_sessions.append(s)
        return s

    decoder = _StubDecoder(text_by_len={8000 + 4800: "確定文"})
    worker = _StubConfirmedWorker(
        decoder,
        partial_config=PartialRecognitionConfig(
            mode="cpu",
            create_cpu_session=_create_cpu,
            on_cpu_partial_start=_on_prewarm,
        ),
    )
    session = worker.new_session()
    assert isinstance(session, PartialRecognitionSession)

    speech = _speech_pcm(8000, amplitude=1500)
    partial_res, _ = session.recognize(
        _make_request(speech, speech_id=1, sequence_id=1)
    )
    assert partial_res.result == [("暫定", None)]
    assert decoder.encode_calls == []
    assert prewarm_calls == 1
    assert not session.needs_preconfirm(1, 8000)

    # 確定時のみ GPU 推論が1回走り、過剰末尾無音（24000 -> 4800）がトリミングされる。
    full_confirmed = np.concatenate((speech, _silence_pcm(24000)))
    confirmed_req = _make_request(
        full_confirmed, speech_id=1, sequence_id=2, confirmed=True
    )
    confirmed_res, _ = session.recognize(confirmed_req)
    assert confirmed_res.result == [("確定文", -1.0)]
    assert decoder.encode_calls == [8000 + 4800]
    # RecognitionStorage へ渡る request.voice 自体は完全長を維持する。
    assert confirmed_req.voice.size == 8000 + 24000
    assert cpu_sessions[0].closed is True
    assert session.consume_execution_diagnostics() == {
        "confirmed_reuse": "trimmed",
        "preconfirmed": False,
        "trimmed_samples": 19200,
    }


def test_reused_snapshot_restores_offloaded_model_for_redecode_and_masks_parakeet_score(
    tmp_path: Path,
) -> None:
    from speech_recognizer_nemo.parakeet_worker import ParakeetWorker

    dict_path = tmp_path / "proper_nouns_nbest.csv"
    dict_path.write_text(
        "surface,yomi,aliases,priority,enabled\n"
        "藍沢,アイザワ,,10,true\n"
        "相沢,アイザワ,,10,true\n",
        encoding="utf-8",
    )
    dictionary = ProperNounDictionary.load_from_csv(dict_path)
    speech = _speech_pcm(8000, amplitude=1500)
    decoder = _StubDecoder(
        text_by_len={8000: "あいざわです"},
        redecode_text="藍沢です",
    )

    class _StubParakeetWorker(ParakeetWorker):
        def __init__(self) -> None:
            self.logger = logging.getLogger("test.parakeet_tail")
            self.log_conversation = False
            self.s2t = decoder  # type: ignore[assignment]  # reason: 実GPUなしでParakeetのスコア欠測と再デコード契約を検証する。
            self.proper_noun_dictionary = dictionary
            self.post_processor = RecognizerPostProcessor(dictionary)
            self.context_biasing_config = ProperNounContextBiasingConfig(
                enabled=False, beam_size=4
            )
            self.nbest_reranking_config = ProperNounNbestRerankingConfig(
                enabled=True, beam_size=4
            )
            self.partial_config = PartialRecognitionConfig(mode="gpu")

    worker = _StubParakeetWorker()
    session = worker.new_session()
    assert isinstance(session, PartialRecognitionSession)

    partial_res, _ = session.recognize(
        _make_request(speech, speech_id=1, sequence_id=1)
    )
    # Parakeet の公開応答スコアは常に None、スナップショット内部には数値スコアを保持。
    assert partial_res.result == [("あいざわです", None)]
    snapshot = session._tail_snapshot  # noqa: SLF001  # reason: 内部スコア保持を検証する。
    assert snapshot is not None
    assert snapshot.raw_result == (("あいざわです", -1.0),)

    # 暫定後にモデルが CPU 退避されていても、再デコード前に自動復帰して完了する。
    decoder.is_offloaded_to_cpu = True
    confirmed_res, trace = session.recognize(
        _make_request(
            np.concatenate((speech, _silence_pcm(12000))),
            speech_id=1,
            sequence_id=2,
            confirmed=True,
        )
    )
    assert decoder.is_offloaded_to_cpu is False
    assert decoder.encode_calls == [8000]
    assert decoder.redecode_calls == 1
    assert confirmed_res.result == [("藍沢です", None)]
    assert trace is not None
    assert trace["decode_path"] == "nbest_rerank"
    assert (
        session.consume_execution_diagnostics()["confirmed_reuse"] == "reused_redecode"
    )


def test_long_utterance_reused_confirmation_triggers_cuda_cache_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """10 秒以上の長発話が再デコードなしの再利用で確定した場合も CUDA キャッシュ回収が呼ばれる。"""
    long_speech = _speech_pcm(16000 * 10, amplitude=1500)
    decoder = _StubDecoder(text_by_len={long_speech.size: "長い発話です"})
    worker = _StubConfirmedWorker(
        decoder, partial_config=PartialRecognitionConfig(mode="gpu")
    )
    clear_calls: list[tuple[bool, int, bool]] = []

    def _record_clear(*, confirmed: bool, voice_size: int, used_redecode: bool) -> None:
        clear_calls.append((confirmed, voice_size, used_redecode))

    monkeypatch.setattr(worker, "_maybe_clear_cuda_cache", _record_clear)
    session = worker.new_session()
    assert isinstance(session, PartialRecognitionSession)

    session.recognize(_make_request(long_speech, speech_id=1, sequence_id=1))
    confirmed_audio = np.concatenate((long_speech, _silence_pcm(16000)))
    res, _ = session.recognize(
        _make_request(confirmed_audio, speech_id=1, sequence_id=2, confirmed=True)
    )
    assert res.result == [("長い発話です", -1.0)]
    assert decoder.encode_calls == [long_speech.size]
    assert clear_calls == [(True, int(confirmed_audio.size), False)]
