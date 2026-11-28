"""破損した事前配置ファイルを推論に渡さず、そのまま保持する。"""

from pathlib import Path
from unittest.mock import patch

import pytest
from speech_recognizer_nemo import parakeet_asset as asset


def test_corrupt_cache(tmp_path: Path) -> None:
    file = tmp_path / asset.FILENAME
    file.write_bytes(b"incomplete")
    with (
        patch.object(asset, "hf_hub_download", return_value=str(file)) as download,
        pytest.raises(ValueError, match="SHA-256"),
    ):
        asset.resolve_parakeet()
    download.assert_called_once_with(
        asset.MODEL, asset.FILENAME, revision=asset.REVISION, local_files_only=True
    )
    assert file.read_bytes() == b"incomplete"
