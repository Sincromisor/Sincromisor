"""TinyASR日本語モデルと付属VADを固定版から準備し、起動前に照合する。"""

import argparse
import gzip
import hashlib
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

REVISION = "688bb321efd4609a4ff1378647faba0a6ce4e48e"
REPOSITORY = "TelegramMessenger/TinyASR"
# 配布された圧縮資材と、実際にネイティブライブラリが読む展開後の両方を照合する。
ASSETS = {
    "ja.tzf": (
        "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7",
        "a26b9d0a81371d26fd8bb53feff6488051496d9843da86a74f5838dc560b6da8",
    ),
    "silero_vad.onnx": (
        "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
        "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
    ),
}


def _matches(path: Path, digest: str) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == digest


def verify_assets(directory: Path) -> None:
    """展開済みの固定資材だけを検証する。起動時にネットワーク取得へ戻らない。"""
    for name, (_, digest) in ASSETS.items():
        if not _matches(directory / name, digest):
            raise ValueError(f"TinyASR asset is missing or mismatched: {name}")


def prepare_assets(directory: Path) -> None:
    """資材を一時ディレクトリへ取得し、照合に成功したものだけを公開する。"""
    directory.mkdir(parents=True, exist_ok=True)
    for name, (compressed_digest, digest) in ASSETS.items():
        if _matches(directory / name, digest):
            continue
        _prepare_asset(directory, name, compressed_digest, digest)
    verify_assets(directory)


def _prepare_asset(
    directory: Path, name: str, compressed_digest: str, digest: str
) -> None:
    with TemporaryDirectory(dir=directory) as temporary:
        archive = Path(temporary) / f"{name}.gz"
        expanded = Path(temporary) / name
        url = f"https://huggingface.co/{REPOSITORY}/resolve/{REVISION}/models/{name}.gz"
        with urlopen(url, timeout=60) as response, archive.open("wb") as output:
            shutil.copyfileobj(response, output)
        if not _matches(archive, compressed_digest):
            raise ValueError(f"Downloaded TinyASR asset mismatched: {name}")
        with gzip.open(archive, "rb") as response, expanded.open("wb") as output:
            shutil.copyfileobj(response, output)
        if not _matches(expanded, digest):
            raise ValueError(f"Expanded TinyASR asset mismatched: {name}")
        expanded.replace(directory / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    prepare_assets(parser.parse_args().directory)
