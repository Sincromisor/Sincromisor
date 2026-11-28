"""累積音声の境界、結果の引継ぎ、辞書補正と失敗の伝播を確認する。"""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
from sincro_models import SpeechExtractorResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor
from speech_recognizer_nemo.parakeet_worker import ParakeetWorker


def test_cumulative_audio_and_correction() -> None:
    model = Mock()
    model.transcribe.side_effect = [
        [""],
        [SimpleNamespace(text="しんくろみそーる")],
        ["しんくろみそーる"],
        RuntimeError("推論失敗"),
    ]
    worker = object.__new__(ParakeetWorker)
    worker.model = model
    dictionary = ProperNounDictionary.load_from_csv(
        Path(__file__).parent / "fixtures/proper_nouns.csv"
    )
    worker.post_processor = RecognizerPostProcessor(dictionary)
    session = worker.new_session()
    for seq, (speech, samples, final, expected) in enumerate(
        [
            (1, [-32768], False, ""),
            (1, [-32768, 16384], True, "Sincromisor"),
            (2, [8192], False, "しんくろみそーる"),
        ]
    ):
        request = SpeechExtractorResult(
            session_id="test",
            start_at=1.25,
            speech_id=speech,
            sequence_id=seq,
            voice=np.array(samples, dtype=np.int16),
            confirmed=final,
        )
        result, trace = session.recognize(request)
        audio = model.transcribe.call_args.args[0][0]
        np.testing.assert_array_equal(
            audio, np.asarray(samples, dtype=np.float32) / 32768, strict=True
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
            assert trace
            assert trace["raw_text"] == "しんくろみそーる"
        else:
            assert trace is None
    with pytest.raises(RuntimeError, match="推論失敗"):
        session.recognize(
            SpeechExtractorResult(
                session_id="test", start_at=2, voice=np.ones(1, dtype=np.int16)
            )
        )
    assert model.transcribe.call_count == 4
    session.close()
