"""起動引数と環境変数の読取り・検証を確認する。"""

import pytest
from japanese_analyzer.models import JapaneseAnalyzerProcessArgument
from pydantic import ValidationError


def test_default_arguments(monkeypatch):
    for key in (
        "SINCRO_ANALYZER_HOST",
        "SINCRO_ANALYZER_PORT",
        "SINCRO_ANALYZER_VOICEVOX_HOST",
        "SINCRO_ANALYZER_VOICEVOX_PORT",
        "SINCRO_ANALYZER_VOICEVOX_CONNECT_TIMEOUT",
        "SINCRO_ANALYZER_VOICEVOX_READ_TIMEOUT",
        "SINCRO_CONSUL_AGENT_HOST",
        "SINCRO_CONSUL_AGENT_PORT",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr("sys.argv", ["JapaneseAnalyzerProcess.py"])

    args = JapaneseAnalyzerProcessArgument.argparse()

    assert args.host == "127.0.0.1"
    assert args.port == 8008
    assert args.voicevox_host == "127.0.0.1"
    assert args.voicevox_port == 50021
    assert args.voicevox_connect_timeout == 5.0
    assert args.voicevox_read_timeout == 30.0
    assert args.consul_agent_host is None
    assert args.log_file is None


def test_env_and_cli_override(monkeypatch):
    monkeypatch.setenv("SINCRO_ANALYZER_HOST", "0.0.0.0")
    monkeypatch.setenv("SINCRO_ANALYZER_PORT", "8018")
    monkeypatch.setenv("SINCRO_ANALYZER_VOICEVOX_HOST", "voicevox.internal")
    monkeypatch.setenv("SINCRO_ANALYZER_VOICEVOX_PORT", "50121")
    monkeypatch.setenv("SINCRO_ANALYZER_VOICEVOX_CONNECT_TIMEOUT", "2.5")
    monkeypatch.setenv("SINCRO_ANALYZER_VOICEVOX_READ_TIMEOUT", "12.0")
    monkeypatch.setattr(
        "sys.argv",
        [
            "JapaneseAnalyzerProcess.py",
            "--port",
            "8028",
            "--voicevox-host",
            "127.0.0.2",
        ],
    )

    args = JapaneseAnalyzerProcessArgument.argparse()

    assert args.host == "0.0.0.0"
    assert args.port == 8028
    assert args.voicevox_host == "127.0.0.2"
    assert args.voicevox_port == 50121
    assert args.voicevox_connect_timeout == 2.5
    assert args.voicevox_read_timeout == 12.0


@pytest.mark.parametrize(
    ("env_name", "env_value"),
    [
        ("SINCRO_ANALYZER_HOST", "   "),
        ("SINCRO_ANALYZER_VOICEVOX_HOST", ""),
        ("SINCRO_ANALYZER_PORT", "0"),
        ("SINCRO_ANALYZER_PORT", "65536"),
        ("SINCRO_ANALYZER_VOICEVOX_PORT", "0"),
        ("SINCRO_ANALYZER_VOICEVOX_CONNECT_TIMEOUT", "0"),
        ("SINCRO_ANALYZER_VOICEVOX_CONNECT_TIMEOUT", "inf"),
        ("SINCRO_ANALYZER_VOICEVOX_READ_TIMEOUT", "-1"),
        ("SINCRO_ANALYZER_VOICEVOX_READ_TIMEOUT", "nan"),
    ],
)
def test_invalid_arguments_rejected(monkeypatch, env_name, env_value):
    monkeypatch.setenv(env_name, env_value)
    monkeypatch.setattr("sys.argv", ["JapaneseAnalyzerProcess.py"])

    with pytest.raises(ValidationError):
        JapaneseAnalyzerProcessArgument.argparse()
