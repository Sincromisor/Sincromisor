"""VoiceSynthesizerProcessArgumentの既定値、クエリ取得先切替、解析タイムアウト検証を確認する。"""

import pytest
from pydantic import ValidationError
from voice_synthesizer.analyzer_client import (
    DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS,
    DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS,
    DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS,
    AnalyzerClientConfig,
)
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

_ANALYZER_ENV_KEYS = (
    "SINCRO_SYNTHESIZER_QUERY_SOURCE",
    "SINCRO_SYNTHESIZER_ANALYZER_CONNECT_TIMEOUT",
    "SINCRO_SYNTHESIZER_ANALYZER_READ_TIMEOUT",
    "SINCRO_SYNTHESIZER_ANALYZER_RECOVERY_COOLDOWN",
)


def _clear_analyzer_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in _ANALYZER_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)


def test_default_query_source_and_analyzer_timeouts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """未指定時は既定で独立した日本語解析サービスと短い待機上限を選択する。"""
    _clear_analyzer_env(monkeypatch)
    monkeypatch.setattr("sys.argv", _BASE_ARGS)

    args = VoiceSynthesizerProcessArgument.argparse()

    assert args.query_source == "japanese_analyzer"
    assert args.analyzer_connect_timeout == DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS
    assert args.analyzer_read_timeout == DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS
    assert args.analyzer_recovery_cooldown == DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS
    assert args.analyzer_client_config() == AnalyzerClientConfig()


def test_query_source_and_timeouts_can_override_via_env_and_cli(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """環境変数またはCLI引数で直接接続(direct)と待機・復帰秒数を上書きできる。"""
    _clear_analyzer_env(monkeypatch)
    monkeypatch.setenv("SINCRO_SYNTHESIZER_QUERY_SOURCE", "direct")
    monkeypatch.setenv("SINCRO_SYNTHESIZER_ANALYZER_CONNECT_TIMEOUT", "0.8")
    monkeypatch.setenv("SINCRO_SYNTHESIZER_ANALYZER_READ_TIMEOUT", "2.5")
    monkeypatch.setenv("SINCRO_SYNTHESIZER_ANALYZER_RECOVERY_COOLDOWN", "10.0")
    monkeypatch.setattr("sys.argv", _BASE_ARGS)

    env_args = VoiceSynthesizerProcessArgument.argparse()
    assert env_args.query_source == "direct"
    assert env_args.analyzer_client_config() == AnalyzerClientConfig(
        connect_timeout=0.8,
        read_timeout=2.5,
        recovery_cooldown=10.0,
    )

    monkeypatch.setattr(
        "sys.argv",
        [
            *_BASE_ARGS,
            "--query-source",
            "japanese_analyzer",
            "--analyzer-connect-timeout",
            "1.2",
            "--analyzer-read-timeout",
            "4.0",
            "--analyzer-recovery-cooldown",
            "20.0",
        ],
    )
    cli_args = VoiceSynthesizerProcessArgument.argparse()
    assert cli_args.query_source == "japanese_analyzer"
    assert cli_args.analyzer_client_config() == AnalyzerClientConfig(
        connect_timeout=1.2,
        read_timeout=4.0,
        recovery_cooldown=20.0,
    )


@pytest.mark.parametrize(
    ("flag", "value"),
    [
        ("--query-source", "unknown"),
        ("--analyzer-connect-timeout", "0"),
        ("--analyzer-connect-timeout", "-1"),
        ("--analyzer-read-timeout", "nan"),
        ("--analyzer-recovery-cooldown", "inf"),
    ],
)
def test_invalid_analyzer_arguments_are_rejected(
    monkeypatch: pytest.MonkeyPatch, flag: str, value: str
) -> None:
    """未知の取得先や非正・非有限の待機上限は起動時に拒否する。"""
    _clear_analyzer_env(monkeypatch)
    monkeypatch.setattr("sys.argv", [*_BASE_ARGS, flag, value])

    with pytest.raises(ValidationError):
        VoiceSynthesizerProcessArgument.argparse()
