"""DeNA版Parakeetの固定重みを共有キャッシュから解決する。"""

import hashlib
from pathlib import Path

from huggingface_hub import hf_hub_download
from huggingface_hub.errors import LocalEntryNotFoundError

MODEL = "dena-ai/parakeet-tdt_ctc-0.6b-ja-dialogue"
REVISION = "839ce2508439c6865394a18f0e0899eec925fe3d"
FILENAME = "parakeet-tdt_ctc-0.6b-ja-dialogue.nemo"
SHA256 = "66a2c8fc6781e9a4564097b83056a6516bfb951af7f7f198c4399b6c737fe635"


def resolve_parakeet() -> Path:
    """欠損時だけHubに取得を委ね、事前配置されたファイルも毎回照合する。"""
    try:
        filename = hf_hub_download(
            MODEL, FILENAME, revision=REVISION, local_files_only=True
        )
    except LocalEntryNotFoundError:
        filename = hf_hub_download(MODEL, FILENAME, revision=REVISION)
    path = Path(filename)
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != SHA256:
            raise ValueError(f"Parakeetの重みのSHA-256が一致しません: {path}")
    return path
