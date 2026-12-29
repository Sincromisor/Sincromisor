"""TextProcessorRequest.speaker_role の ChatTurnInput / MastraClient ヘッダー伝播を検証する。"""

from __future__ import annotations

import pytest
from sincro_models import ChatHistory, ChatMessage, TextProcessorRequest
from text_processor.chat_backend import ChatTurnInput, SpeakerRole
from text_processor.mastra_client import MastraClient


def _make_request(
    speaker_id: str, speaker_name: str, speaker_role: SpeakerRole
) -> TextProcessorRequest:
    msg = ChatMessage(
        speech_id=1,
        message_id="01J00000000000000000000001",
        message_type="user",
        speaker_id=speaker_id,
        speaker_name=speaker_name,
        expression_code=None,
        message="テスト発話",
        created_at=1_700_000_000.0,
    )
    return TextProcessorRequest(
        session_id="sess-role-1",
        sequence_id=1,
        confirmed=True,
        speaker_role=speaker_role,
        history=ChatHistory(messages=[msg]),
        request_message=msg,
    )


@pytest.mark.parametrize("role", ["admin", "member", "guest"])
def test_family_backend_forwards_speaker_role_header(role: SpeakerRole) -> None:
    req = _make_request("01USER1234567890", "花子", role)
    turn = ChatTurnInput.from_request(req)
    assert turn.speaker_id == "01USER1234567890"
    assert turn.speaker_name == "花子"
    assert turn.speaker_role == role

    client = MastraClient(
        "http://agent-server:4111",
        "token-test",
        "sincromisor-family",
        backend_kind="family",
    )
    headers = client._build_headers(  # noqa: SLF001
        speculative_id=None,
        speaker_id=turn.speaker_id,
        speaker_name=turn.speaker_name,
        speaker_role=turn.speaker_role,
    )
    assert headers["X-Sincro-Speaker-Id"] == "01USER1234567890"
    assert headers["X-Sincro-Speaker-Role"] == role
    assert "X-Sincro-Speaker-Name" in headers


def test_specialist_backend_omits_speaker_headers() -> None:
    client = MastraClient(
        "http://agent-server:4111",
        "token-test",
        "sincromisor-character",
        backend_kind="specialist",
    )
    headers = client._build_headers(  # noqa: SLF001
        speculative_id=None,
        speaker_id="01USER1234567890",
        speaker_name="花子",
        speaker_role="admin",
    )
    assert "X-Sincro-Speaker-Id" not in headers
    assert "X-Sincro-Speaker-Name" not in headers
    assert "X-Sincro-Speaker-Role" not in headers
