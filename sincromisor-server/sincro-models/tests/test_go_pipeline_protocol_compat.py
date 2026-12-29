"""Go producer payload と既存 Pydantic ``from_msgpack`` の互換性を検証する。"""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

import msgpack
import numpy as np
import pytest
from pydantic import ValidationError
from sincro_models import (
    CancelTargets,
    ChatHistory,
    ChatMessage,
    PipelineCancelControl,
    PipelineCommitControl,
    SpeechExtractorInitializeRequest,
    SpeechExtractorResult,
    TextProcessorRequest,
)

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
GO_MODULE = REPOSITORY_ROOT / "sincromisor-server" / "sincro-rtc"
GO_HELPER = "./internal/pipeline/protocol/testdata/generate_go_payloads.go"


def test_go_payloads_decode_with_existing_pydantic_models() -> None:
    """固定 module cwd で Go helper を実行し、3 producer 方向を production decoder で読む。"""
    with tempfile.TemporaryDirectory(prefix="sincro-go-payloads-") as temporary:
        output_dir = Path(temporary)
        subprocess.run(
            ["go", "run", GO_HELPER, "--output-dir", str(output_dir)],
            cwd=GO_MODULE,
            check=True,
        )

        control = PipelineCancelControl.from_msgpack(
            (output_dir / "pipeline_cancel_control.msgpack").read_bytes()
        )
        targets = CancelTargets()
        targets.add(control)
        assert targets.matches(42, 1)
        assert not targets.matches(42, 2)
        commit = PipelineCommitControl.from_msgpack(
            (output_dir / "pipeline_commit_control.msgpack").read_bytes()
        )
        assert commit == PipelineCommitControl(
            control="commit",
            session_id="fixture-session",
            speech_id=42,
            attempt_id=1,
        )
        initialize = SpeechExtractorInitializeRequest.from_msgpack(
            (output_dir / "extractor_initialize.msgpack").read_bytes(),
        )
        assert initialize == SpeechExtractorInitializeRequest(
            session_id="fixture-session",
            start_at=1_700_000_000.125,
            voice_sampling_rate=16_000,
            voice_sample_bytes=2,
            voice_channels=1,
            start_speech_id=42,
            sequence_offset=6,
        )

        extractor = SpeechExtractorResult.from_msgpack(
            (output_dir / "extractor_result.msgpack").read_bytes(),
        )
        assert extractor.session_id == "fixture-session"
        assert extractor.speech_id == 42
        assert extractor.sequence_id == 7
        assert extractor.start_at == 1_700_000_000.5
        assert extractor.confirmed is True
        assert np.array_equal(
            extractor.voice,
            np.array([-32768, -1, 0, 1, 32767], dtype=np.int16),
        )

        request = TextProcessorRequest.from_msgpack(
            (output_dir / "text_processor_request.msgpack").read_bytes(),
        )
        expected_message = ChatMessage(
            speech_id=42,
            message_id="01J00000000000000000000001",
            message_type="user",
            speaker_id="fixture-user",
            speaker_name="利用者",
            expression_code=None,
            message="固定された認識文",
            created_at=1_700_000_001.25,
        )
        assert request == TextProcessorRequest(
            session_id="fixture-session",
            sequence_id=7,
            confirmed=True,
            speaker_role="member",
            history=ChatHistory(messages=[expected_message]),
            request_message=expected_message,
        )


@pytest.mark.parametrize("bad_role", ["owner", "", 123, None])
def test_text_processor_request_rejects_invalid_speaker_role(bad_role: object) -> None:
    msg = ChatMessage(
        speech_id=1,
        message_id="01J00000000000000000000001",
        message_type="user",
        speaker_id="local-default",
        speaker_name="",
        expression_code=None,
        message="テスト",
        created_at=1_700_000_001.25,
    )
    valid = TextProcessorRequest(
        session_id="s1",
        sequence_id=1,
        confirmed=True,
        speaker_role="admin",
        history=ChatHistory(messages=[msg]),
        request_message=msg,
    )
    raw = msgpack.unpackb(valid.to_msgpack())
    raw["speaker_role"] = bad_role
    with pytest.raises(ValidationError):
        TextProcessorRequest.from_msgpack(msgpack.packb(raw))

    del raw["speaker_role"]
    with pytest.raises(ValueError, match="speaker_role"):
        TextProcessorRequest.from_msgpack(msgpack.packb(raw))


def test_legacy_extractor_initialization_defaults_to_first_ids() -> None:
    original = SpeechExtractorInitializeRequest(session_id="legacy")
    fields = msgpack.unpackb(original.to_msgpack())
    del fields["start_speech_id"]
    del fields["sequence_offset"]
    assert (
        SpeechExtractorInitializeRequest.from_msgpack(msgpack.packb(fields)) == original
    )


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("start_speech_id", -1),
        ("start_speech_id", 2**63),
        ("sequence_offset", -1),
        ("sequence_offset", 2**63 - 1),
        ("start_speech_id", "1"),
        ("sequence_offset", True),
    ],
)
def test_invalid_extractor_initialization_is_rejected(field, value) -> None:
    fields = msgpack.unpackb(
        SpeechExtractorInitializeRequest(session_id="invalid").to_msgpack()
    )
    fields[field] = value
    with pytest.raises(ValidationError):
        SpeechExtractorInitializeRequest.from_msgpack(msgpack.packb(fields))
