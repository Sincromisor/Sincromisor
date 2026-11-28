"""固定版のONNX本体・外部重み・tokenizerを検証し、明示的な準備時だけ取得する。"""

import argparse
import hashlib
from pathlib import Path
from urllib.request import urlopen

REVISION = "71287e980fff51b1d185c9ab93d5597766aa4e05"
REPOSITORY = "ayousanz/kodama-ja-streaming-small"
ASSETS = {
    "onnx/cross_kv_prefill.onnx": "b1eb5a176651cf69c68c6bf1e43827ebd900f0093c5d2152166c08302d3404fd",
    "onnx/cross_kv_prefill.onnx.data": "ab3d4f810d495722adb091ac83cc0e4afc9f118c82ba0dd192eedef733115f1b",
    "onnx/decoder_step_crosskv.int8a.onnx": "1860d39caa1b7329848a7a45eecb45ad647d033e0c18398f8bf69112ed431083",
    "onnx/encoder.onnx": "bc3738dc18aa366d7b306c907896b3fea51dcfc8284e7dbb79f32c9c2563a497",
    "onnx/encoder.onnx.data": "6283dfebf6f07e541c395c2d6b0f04c761f0c0fe494c697cae41fdb802afe20d",
    "tokenizer.json": "28bbc54a47dfa33673affa26010f23ac452685b18c76e81451d9b3ea25a54d54",
}


def _matches(path: Path, digest: str) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == digest


def verify_assets(directory: Path) -> None:
    """起動時は全資材を照合するだけにし、欠損・改変時はネットワークへ逃がさない。"""
    for name, digest in ASSETS.items():
        if not _matches(directory / name, digest):
            raise ValueError(f"Kodama asset is missing or mismatched: {name}")


def prepare_assets(directory: Path) -> None:
    """固定版を一時ファイルへ取り、照合成功後だけモデルファイルとして公開する。"""
    for name, digest in ASSETS.items():
        target = directory / name
        if _matches(target, digest):
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(target.suffix + ".download")
        try:
            with (
                urlopen(
                    f"https://huggingface.co/{REPOSITORY}/resolve/{REVISION}/{name}",
                    timeout=60,
                ) as response,
                temporary.open("wb") as output,
            ):
                while chunk := response.read(1024 * 1024):
                    output.write(chunk)
            if not _matches(temporary, digest):
                raise ValueError(f"Downloaded Kodama asset mismatched: {name}")
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)
    verify_assets(directory)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    prepare_assets(parser.parse_args().directory)
