"""固定資材取得時と起動時のハッシュ照合を確認する。"""

import gzip
import hashlib
import io

import pytest
from speech_recognizer_cpu import tinyasr_assets


def test_prepare_verify_and_no_redownload(tmp_path, monkeypatch) -> None:
    content = b"test model"
    compressed = gzip.compress(content)
    monkeypatch.setattr(
        tinyasr_assets,
        "ASSETS",
        {
            "ja.tzf": (
                hashlib.sha256(compressed).hexdigest(),
                hashlib.sha256(content).hexdigest(),
            )
        },
    )
    calls = []

    def download(url, timeout):
        calls.append(url)
        return io.BytesIO(compressed)

    monkeypatch.setattr(tinyasr_assets, "urlopen", download)
    tinyasr_assets.prepare_assets(tmp_path)
    assert (tmp_path / "ja.tzf").read_bytes() == content
    tinyasr_assets.verify_assets(tmp_path)
    tinyasr_assets.prepare_assets(tmp_path)
    assert len(calls) == 1
    assert tinyasr_assets.REVISION in calls[0]
    (tmp_path / "ja.tzf").write_bytes(b"invalid")
    with pytest.raises(ValueError, match="missing or mismatched"):
        tinyasr_assets.verify_assets(tmp_path)


def test_wrong_download_is_not_published(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(
        tinyasr_assets, "urlopen", lambda *args, **kwargs: io.BytesIO(b"invalid")
    )
    with pytest.raises(ValueError, match="Downloaded TinyASR asset mismatched"):
        tinyasr_assets.prepare_assets(tmp_path)
    assert not (tmp_path / "ja.tzf").exists()
