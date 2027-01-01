"""暫定と確定を共通実行器で処理し、実際のファイルとS3への引き渡しを数える。"""

import asyncio
from unittest.mock import Mock

import pytest
from pydantic import ValidationError
from sincro_recognizer.recognizer_execution import RecognizerExecution
from sincro_recognizer.storage_settings import StorageSettings, create_storage
from test_recognition_storage import request, result


@pytest.mark.parametrize("mode", ["off", "local", "s3", "both", ""])
def test_storage_policy(mode, tmp_path, monkeypatch):
    class Worker:
        def close(self):
            pass

        def new_session(self):
            return self

        def recognize(self, audio):
            return result(audio), None

    monkeypatch.setattr(
        "sincro_recognizer.recognition_storage_writer.shutil.which", lambda _: None
    )
    settings = StorageSettings.model_validate(
        {
            "storage": mode,
            "voice_log_dir": str(tmp_path),
            "s3_access_key": "test",
            "s3_secret_key": "test",
            "consul_agent_host": None,
            "consul_agent_port": None,
            "log_file": None,
        }
    )
    discover = Mock()
    storage = create_storage(settings, discover)
    assert (storage is None) == (mode == "off")
    execution = RecognizerExecution(Worker, storage=storage)
    try:
        for confirmed in (False, True):
            audio = request(confirmed=confirmed)
            assert asyncio.run(
                execution.recognize(execution.new_session(), audio)
            ) == result(audio)
    finally:
        execution.close()
        if storage:
            storage.close()
    assert (
        discover.call_count
        == discover.return_value.export_result_to_s3.call_count
        == int(mode in ("s3", "both", ""))
    )
    assert (
        len(list(tmp_path.rglob("*.json")))
        == len(list(tmp_path.rglob("*.wav")))
        == int(mode in ("local", "both", ""))
    )


@pytest.mark.parametrize("mode", ["local", "s3", "both", "unexpected"])
def test_missing_destination(mode):
    with pytest.raises(ValidationError):
        StorageSettings.model_validate(
            {
                "storage": mode,
                "voice_log_dir": None,
                "s3_access_key": None,
                "s3_secret_key": None,
                "consul_agent_host": None,
                "consul_agent_port": None,
                "log_file": None,
            }
        )
