"""VoiceSynthesizerProcessArgumentの既定値とクエリ取得先切替を検証する。"""

import pytest
from pydantic import ValidationError
from voice_synthesizer.models import VoiceSynthesizerProcessArgument

_BASE_ARGS = [
    "VoiceSynthesizerProcess.py",
    "--public-bind-host",
    "voice-synthesizer",
    "--s3-access-key",
    "test-access",
    "--s3-secret-key",
    "test-secret",
]


def test_default_query_source_is_japanese_analyzer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """未指定時は既定で独立した日本語解析サービスを選択する。"""
    monkeypatch.delenv("SINCRO_SYNTHESIZER_QUERY_SOURCE", raising=False)
    monkeypatch.setattr("sys.argv", _BASE_ARGS)

    args = VoiceSynthesizerProcessArgument.argparse()

    assert args.query_source == "japanese_analyzer"


def test_query_source_can_switch_to_direct_via_env_and_cli(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """環境変数またはCLI引数で直接接続(direct)へ戻せる。"""
    monkeypatch.setenv("SINCRO_SYNTHESIZER_QUERY_SOURCE", "direct")
    monkeypatch.setattr("sys.argv", _BASE_ARGS)
    env_args = VoiceSynthesizerProcessArgument.argparse()
    assert env_args.query_source == "direct"

    monkeypatch.setattr(
        "sys.argv", [*_BASE_ARGS, "--query-source", "japanese_analyzer"]
    )
    cli_args = VoiceSynthesizerProcessArgument.argparse()
    assert cli_args.query_source == "japanese_analyzer"


def test_invalid_query_source_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    """未知のクエリ取得先指定は起動時に拒否する。"""
    monkeypatch.delenv("SINCRO_SYNTHESIZER_QUERY_SOURCE", raising=False)
    monkeypatch.setattr("sys.argv", [*_BASE_ARGS, "--query-source", "unknown"])

    with pytest.raises(ValidationError):
        VoiceSynthesizerProcessArgument.argparse()
