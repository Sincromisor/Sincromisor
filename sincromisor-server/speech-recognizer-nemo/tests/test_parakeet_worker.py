"""通常復号の入力と、確定時の再探索・採否・設定復元をモデル境界で確認する。"""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
import torch
from omegaconf import OmegaConf
from sincro_models import SpeechExtractorResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from speech_recognizer_nemo.parakeet_worker import (
    ParakeetDecoder,
    ParakeetWorker,
    ProperNounContextBiasingConfig,
    ProperNounNbestRerankingConfig,
)


class Model:
    def __init__(self):
        self.cfg = SimpleNamespace(
            decoding=OmegaConf.create({"strategy": "greedy_batch", "beam": {}})
        )
        self.decoding = SimpleNamespace(rnnt_decoder_predictions_tensor=self.decode)
        self.encoded = []
        self.calls = []
        self.outputs = {"baseline": [("", -1)], "context_biasing": [], "nbest": []}

    def parameters(self):
        return iter([torch.zeros(1)])

    def named_children(self):
        return iter(())

    def to(self, *args, **kwargs):
        return self

    def _transcribe_on_begin(self, audio, config):
        assert torch.is_inference_mode_enabled()

    def _transcribe_on_end(self, config):
        pass

    def _transcribe_input_processing(self, audio, config):
        return [(torch.from_numpy(audio)[None, :], torch.tensor([len(audio)]))]

    def forward(self, input_signal, input_signal_length):
        self.encoded.append(input_signal)
        return input_signal, input_signal_length

    def change_decoding_strategy(self, config, *, verbose):
        self.cfg.decoding = config

    def decode(self, encoded, length, *, return_hypotheses):
        assert encoded is self.encoded[-1]
        assert return_hypotheses
        config = self.cfg.decoding
        phase = "baseline"
        if config.strategy == "malsd_batch":
            assert not config.beam.allow_cuda_graphs
            assert not config.beam.return_best_hypothesis
            if config.beam.get("boosting_tree"):
                phase = "context_biasing"
                assert set(config.beam.boosting_tree.key_phrases_list) == {
                    "たぶんね",
                    "タブンネ",
                }
                assert config.beam.beam_size == 3
            else:
                phase = "nbest"
                assert config.beam.beam_size == 5
        self.calls.append(phase)
        outputs = self.outputs[phase]
        if isinstance(outputs, Exception):
            raise outputs
        hypotheses = [
            SimpleNamespace(text=text, score=score) for text, score in outputs
        ]
        return [hypotheses[0] if phase == "baseline" else hypotheses]


def test_decoder_disables_cuda_graphs_in_baseline_and_candidate_config(monkeypatch):
    model = Model()
    model.cur_decoder = "rnnt"
    model.decoding.durations = [0, 1, 2, 3, 4]
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(
        torch.cuda, "is_bf16_supported", lambda including_emulation=False: True
    )
    monkeypatch.setattr(torch.cuda, "empty_cache", lambda: None)
    monkeypatch.setattr(
        model,
        "parameters",
        lambda: iter([SimpleNamespace(device=torch.device("cuda"))]),
    )
    monkeypatch.setattr(
        "speech_recognizer_nemo.parakeet_worker.EncDecHybridRNNTCTCBPEModel.restore_from",
        lambda *args, **kwargs: SimpleNamespace(eval=lambda: model),
    )
    decoder = ParakeetDecoder(Path("unused"))
    assert decoder.precision == "bf16"
    assert model.cfg.decoding.strategy == "greedy_batch"
    assert model.cfg.decoding.greedy.use_cuda_graph_decoder is False
    assert decoder.build_decoding_config().greedy.use_cuda_graph_decoder is False


@pytest.fixture
def make_worker(monkeypatch):
    def build(bias, nbest):
        model = Model()
        decoder = object.__new__(ParakeetDecoder)
        monkeypatch.setattr(decoder, "model", model, raising=False)
        decoder.default_decoding_config = model.cfg.decoding
        monkeypatch.setattr(
            "speech_recognizer_nemo.parakeet_worker.ParakeetDecoder",
            lambda *_args, **_kwargs: decoder,
        )
        dictionary = ProperNounDictionary.load_from_csv(
            Path(__file__).parent / "fixtures/proper_nouns.csv"
        )
        worker = ParakeetWorker(
            Path("unused"),
            dictionary,
            ProperNounContextBiasingConfig(bias, 3),
            ProperNounNbestRerankingConfig(nbest, 5, "malsd_batch"),
        )
        return worker, model

    return build


@pytest.mark.parametrize("log_conversation", [True, False])
def test_cumulative_audio_and_correction(make_worker, log_conversation):
    worker, model = make_worker(True, True)
    logger = Mock()
    worker.logger = logger
    worker.log_conversation = log_conversation
    session = worker.new_session()
    for seq, (speech, samples, final, raw, expected) in enumerate(
        [
            (1, [-32768], False, "", ""),
            (1, [-32768, 16384], True, "しんくろみそーる", "Sincromisor"),
            (2, [8192], False, "たぶんね", "たぶんね"),
        ]
    ):
        model.outputs["baseline"] = [(raw, -2.0)]
        result, trace = session.recognize(
            SpeechExtractorResult(
                session_id="test",
                start_at=1.25,
                speech_id=speech,
                sequence_id=seq,
                voice=np.array(samples, dtype=np.int16),
                confirmed=final,
            )
        )
        rows = [call.args[0] for call in logger.info.call_args_list]
        assert rows[-1]["event"] == "recognition_processing"
        assert rows[-1]["voice_size"] == len(samples)
        assert ["text" in row for row in rows] == (
            [True, False] if log_conversation else [False]
        )
        if log_conversation:
            assert rows[0]["text"] == expected
        logger.reset_mock()
        np.testing.assert_array_equal(
            model.encoded[-1][0].numpy(),
            np.asarray(samples, dtype=np.float32) / 32768,
            strict=True,
        )
        assert (
            result.session_id,
            result.start_at,
            result.speech_id,
            result.sequence_id,
            result.confirmed,
        ) == ("test", 1.25, speech, seq, final)
        assert result.result == [(expected, None)]
        if final:
            assert trace["raw_text"] == raw
        else:
            assert trace is None
    model.outputs["baseline"] = RuntimeError("推論失敗")
    with pytest.raises(RuntimeError, match="推論失敗"):
        session.recognize(
            SpeechExtractorResult(
                session_id="test", start_at=2, voice=np.ones(1, dtype=np.int16)
            )
        )
    assert model.calls == ["baseline"] * 4
    session.close()


@pytest.mark.parametrize(
    ("bias", "nbest", "boosted", "ranked", "path", "reason"),
    [
        (
            False,
            False,
            [],
            [],
            "baseline",
            "kept_baseline_after_unique_yomi_postprocess",
        ),
        (
            True,
            False,
            [("タブンネです", -3)],
            [],
            "context_biasing",
            "resolved_deferred_candidates_from_context_biasing",
        ),
        (
            True,
            True,
            [("タブンネです", -3)],
            [],
            "context_biasing",
            "context_biasing_already_adopted",
        ),
        (
            False,
            True,
            [],
            [("たぶんねです", -2), ("タブンネです", -3)],
            "nbest_rerank",
            "resolved_deferred_candidates_from_nbest_reranking",
        ),
        (
            True,
            True,
            [("別の語", -2)],
            [("タブンネです", -3)],
            "nbest_rerank",
            "resolved_deferred_candidates_from_nbest_reranking",
        ),
        (
            True,
            False,
            [],
            [],
            "baseline",
            "context_biasing_did_not_resolve_deferred_candidates",
        ),
        (
            False,
            True,
            [],
            [],
            "baseline",
            "nbest_candidates_empty",
        ),
        (
            False,
            True,
            [],
            [("別の語", -1)],
            "baseline",
            "nbest_reranking_did_not_resolve_deferred_candidates",
        ),
        (
            True,
            False,
            RuntimeError("boost"),
            [],
            "baseline",
            "biasing_decode_failed",
        ),
        (
            True,
            True,
            RuntimeError("boost"),
            [("タブンネです", -3)],
            "baseline",
            "biasing_decode_failed",
        ),
        (
            False,
            True,
            [],
            RuntimeError("beam"),
            "baseline",
            "nbest_decode_failed",
        ),
    ],
)
def test_confirmed_retries(make_worker, bias, nbest, boosted, ranked, path, reason):
    worker, model = make_worker(bias, nbest)
    model.outputs.update(
        baseline=[("たぶんねです", -1)], context_biasing=boosted, nbest=ranked
    )
    request = SpeechExtractorResult(
        session_id="test", start_at=0, confirmed=True, voice=np.ones(16, dtype=np.int16)
    )
    result, trace = worker.recognize(request)
    assert trace["decode_path"] == path
    assert trace["decision_reason"] == reason
    assert trace["model"] == "parakeet"
    assert result.result == [
        (
            "タブンネです"
            if path in ("context_biasing", "nbest_rerank")
            else "たぶんねです",
            None,
        )
    ]
    calls = ["baseline"]
    if bias:
        calls.append("context_biasing")
        assert trace["context_biasing"]["adopted"] == (path == "context_biasing")
    if nbest and path != "context_biasing" and reason != "biasing_decode_failed":
        calls.append("nbest")
        assert trace["nbest_reranking"]["adopted"] == (path == "nbest_rerank")
    assert model.calls == calls
    assert len(model.encoded) == 1
    assert model.cfg.decoding.strategy == "greedy_batch"
    model.outputs["baseline"] = [("次の字幕", -7)]
    result, trace = worker.recognize(request.model_copy(update={"confirmed": False}))
    assert result.result == [("次の字幕", None)]
    assert trace is None
    assert model.calls == [*calls, "baseline"]


def test_context_candidate_preserves_unique_correction(make_worker):
    worker, model = make_worker(True, True)
    model.outputs["baseline"] = [("しんくろみそーるとたぶんねの話です", -2)]
    model.outputs["context_biasing"] = [("しんくろみそーるとタブンネの話です", -3)]
    request = SpeechExtractorResult(
        session_id="test", start_at=0, confirmed=True, voice=np.ones(16, dtype=np.int16)
    )
    result, trace = worker.recognize(request)
    assert result.result == [("Sincromisorとタブンネの話です", None)]
    assert trace["decode_path"] == "context_biasing"
    assert model.calls == ["baseline", "context_biasing"]
