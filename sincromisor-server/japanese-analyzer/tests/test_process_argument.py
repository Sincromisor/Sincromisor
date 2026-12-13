"""起動引数と環境変数の読取り・検証を確認する。"""

import pytest
from japanese_analyzer.models import JapaneseAnalyzerProcessArgument
from pydantic import ValidationError


def test_default_arguments(monkeypatch):
    for key in (
        "SINCRO_ANALYZER_HOST",
        "SINCRO_ANALYZER_PORT",
        "SINCRO_ANALYZER_MODE",
        "SINCRO_ANALYZER_VOICEVOX_HOST",
        "SINCRO_ANALYZER_VOICEVOX_PORT",
        "SINCRO_ANALYZER_VOICEVOX_CONNECT_TIMEOUT",
        "SINCRO_ANALYZER_VOICEVOX_READ_TIMEOUT",
        "SINCRO_ANALYZER_MECARI_WORKER",
        "SINCRO_ANALYZER_MECARI_MODEL",
        "SINCRO_ANALYZER_MECARI_STARTUP_TIMEOUT",
        "SINCRO_ANALYZER_MECARI_REQUEST_TIMEOUT",
        "SINCRO_ANALYZER_PROPER_NOUN_DICTIONARY",
        "SINCRO_ANALYZER_NORMALIZATION_RULES",
        "SINCRO_CONSUL_AGENT_HOST",
        "SINCRO_CONSUL_AGENT_PORT",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr("sys.argv", ["JapaneseAnalyzerProcess.py"])

    args = JapaneseAnalyzerProcessArgument.argparse()

    assert args.host == "127.0.0.1"
    assert args.port == 8008
    assert args.analyzer_mode == "voicevox"
    assert args.voicevox_host == "127.0.0.1"
    assert args.voicevox_port == 50021
    assert args.voicevox_connect_timeout == 5.0
    assert args.voicevox_read_timeout == 30.0
    assert args.mecari_worker is None
    assert args.mecari_model is None
    assert args.mecari_startup_timeout == 30.0
    assert args.mecari_request_timeout == 10.0
    assert args.proper_noun_dictionary is None
    assert args.normalization_rules is True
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
        ("SINCRO_ANALYZER_MODE", "unknown"),
        ("SINCRO_ANALYZER_MODE", "mecari"),
        ("SINCRO_ANALYZER_NORMALIZATION_RULES", "maybe"),
        ("SINCRO_ANALYZER_MECARI_STARTUP_TIMEOUT", "0"),
        ("SINCRO_ANALYZER_MECARI_REQUEST_TIMEOUT", "inf"),
    ],
)
def test_invalid_arguments_rejected(monkeypatch, env_name, env_value):
    for key in (
        "SINCRO_ANALYZER_MODE",
        "SINCRO_ANALYZER_MECARI_WORKER",
        "SINCRO_ANALYZER_MECARI_MODEL",
        "SINCRO_ANALYZER_NORMALIZATION_RULES",
        "SINCRO_ANALYZER_MECARI_STARTUP_TIMEOUT",
        "SINCRO_ANALYZER_MECARI_REQUEST_TIMEOUT",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv(env_name, env_value)
    monkeypatch.setattr("sys.argv", ["JapaneseAnalyzerProcess.py"])

    with pytest.raises(ValidationError):
        JapaneseAnalyzerProcessArgument.argparse()


def test_mecari_mode_arguments(monkeypatch):
    monkeypatch.setenv("SINCRO_ANALYZER_MODE", "MECARI")
    monkeypatch.setenv("SINCRO_ANALYZER_MECARI_WORKER", "/opt/mecari_worker")
    monkeypatch.setenv("SINCRO_ANALYZER_MECARI_MODEL", "/opt/mecari_prons_pitch.bin")
    monkeypatch.setenv(
        "SINCRO_ANALYZER_PROPER_NOUN_DICTIONARY", "/opt/proper_nouns.csv"
    )
    monkeypatch.setenv("SINCRO_ANALYZER_NORMALIZATION_RULES", "false")
    monkeypatch.setattr("sys.argv", ["JapaneseAnalyzerProcess.py"])

    args = JapaneseAnalyzerProcessArgument.argparse()

    assert args.analyzer_mode == "mecari"
    assert args.mecari_worker == "/opt/mecari_worker"
    assert args.mecari_model == "/opt/mecari_prons_pitch.bin"
    assert args.proper_noun_dictionary == "/opt/proper_nouns.csv"
    assert args.normalization_rules is False


def test_consul_registration_requires_public_host(monkeypatch):
    """単体起動用の待受先を誤って他コンテナへ案内しない。"""
    monkeypatch.setattr("sys.argv", ["JapaneseAnalyzerProcess.py"])
    monkeypatch.setenv("SINCRO_CONSUL_AGENT_HOST", "consul-agent-synthesizer")
    monkeypatch.delenv("SINCRO_ANALYZER_PUBLIC_BIND_HOST", raising=False)
    with pytest.raises(ValidationError):
        JapaneseAnalyzerProcessArgument.argparse()
    monkeypatch.setenv("SINCRO_ANALYZER_PUBLIC_BIND_HOST", "japanese-analyzer")
    monkeypatch.setenv("SINCRO_ANALYZER_PUBLIC_BIND_PORT", "8018")
    args = JapaneseAnalyzerProcessArgument.argparse()
    assert args.public_bind_host == "japanese-analyzer"
    assert args.public_bind_port == 8018
    monkeypatch.setenv("SINCRO_CONSUL_AGENT_PORT", "65536")
    with pytest.raises(ValidationError):
        JapaneseAnalyzerProcessArgument.argparse()
