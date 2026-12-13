"""固定版のMecariモデルを取得・展開し、SHA-256で検証する。"""

import argparse
import hashlib
import lzma
import tempfile
from pathlib import Path
from urllib.request import urlopen

# 2026-12-13参照の公式リポジトリ・固定ソースコミット・公開モデルリリース。
MECARI_REPOSITORY = "https://github.com/google/mecari"
MECARI_SOURCE_COMMIT = "5faf9a60aa70ca7433ed476d7a0a80c22f476b5a"
MECARI_MODEL_RELEASE = "models-20261212"
MECARI_MODEL_ARCHIVE_NAME = "mecari_prons_pitch.bin.xz"
MECARI_MODEL_FILENAME = "mecari_prons_pitch.bin"
MECARI_MODEL_ARCHIVE_SHA256 = (
    "43c1a804539430e2551fcabe7b6f5ee8f5de0052d3d44602797afbee0a3f27f3"
)
MECARI_MODEL_BIN_SHA256 = (
    "6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281"
)
# XZ展開の上限サイズ（256 MiB）。破損・異常圧縮アーカイブによるディスク枯渇を防ぐ。
MAX_DECOMPRESSED_MODEL_BYTES = 256 * 1024 * 1024
_DOWNLOAD_CHUNK_BYTES = 1024 * 1024
_DOWNLOAD_TIMEOUT_SECONDS = 120


def model_download_url(
    release: str = MECARI_MODEL_RELEASE,
    archive_name: str = MECARI_MODEL_ARCHIVE_NAME,
) -> str:
    """公開モデルの固定リリースURLを返す。"""
    return f"{MECARI_REPOSITORY}/releases/download/{release}/{archive_name}"


def sha256_file(path: Path) -> str:
    """ファイルのSHA-256ダイジェストを小文字16進文字列で返す。"""
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_model_file(
    model_path: Path,
    *,
    expected_sha256: str = MECARI_MODEL_BIN_SHA256,
) -> None:
    """起動時・オフライン検証用。ネットワークへ接続せずモデルの存在とSHA-256だけを照合する。

    Raises:
        FileNotFoundError: モデルファイルが存在しない場合。
        ValueError: SHA-256が期待値と一致しない場合。
    """
    if not model_path.is_file():
        raise FileNotFoundError(f"Mecari model file not found: {model_path.name}")
    actual = sha256_file(model_path)
    if actual != expected_sha256:
        raise ValueError(
            f"Mecari model SHA-256 mismatch for {model_path.name}: "
            f"expected {expected_sha256[:12]}..., got {actual[:12]}..."
        )


def decompress_and_verify_archive(
    archive_path: Path,
    target_path: Path,
    *,
    expected_archive_sha256: str = MECARI_MODEL_ARCHIVE_SHA256,
    expected_bin_sha256: str = MECARI_MODEL_BIN_SHA256,
    max_decompressed_bytes: int = MAX_DECOMPRESSED_MODEL_BYTES,
) -> Path:
    """検証済みXZアーカイブを一意な一時ファイルへ展開し、SHA-256一致後に原子置換する。"""
    if not archive_path.is_file():
        raise FileNotFoundError(f"Mecari archive file not found: {archive_path.name}")
    actual_archive = sha256_file(archive_path)
    if actual_archive != expected_archive_sha256:
        raise ValueError(
            f"Mecari archive SHA-256 mismatch for {archive_path.name}: "
            f"expected {expected_archive_sha256[:12]}..., got {actual_archive[:12]}..."
        )

    target_path.parent.mkdir(parents=True, exist_ok=True)
    # 並行準備でも一時ファイルが衝突しないよう、同一ディレクトリ内へ一意名で生成する。
    temp_bin: Path | None = None
    total_written = 0
    try:
        with (
            tempfile.NamedTemporaryFile(
                mode="wb",
                dir=target_path.parent,
                prefix=f".{target_path.name}.",
                suffix=".tmp",
                delete=False,
            ) as temp_fd,
            lzma.open(archive_path, "rb") as src,
        ):
            temp_bin = Path(temp_fd.name)
            while chunk := src.read(_DOWNLOAD_CHUNK_BYTES):
                total_written += len(chunk)
                if total_written > max_decompressed_bytes:
                    raise ValueError("Decompressed Mecari model exceeded size limit.")
                temp_fd.write(chunk)
        actual_bin = sha256_file(temp_bin)
        if actual_bin != expected_bin_sha256:
            raise ValueError(
                f"Decompressed Mecari model SHA-256 mismatch: "
                f"expected {expected_bin_sha256[:12]}..., got {actual_bin[:12]}..."
            )
        temp_bin.replace(target_path)
    finally:
        if temp_bin is not None:
            temp_bin.unlink(missing_ok=True)
    return target_path


def prepare_model(
    directory: Path,
    *,
    keep_archive: bool = False,
    release: str = MECARI_MODEL_RELEASE,
    archive_name: str = MECARI_MODEL_ARCHIVE_NAME,
    expected_archive_sha256: str = MECARI_MODEL_ARCHIVE_SHA256,
    expected_bin_sha256: str = MECARI_MODEL_BIN_SHA256,
) -> Path:
    """固定版のmecari_prons_pitch.binを用意する。既存ファイルが一致すれば再取得しない。"""
    target_bin = directory / MECARI_MODEL_FILENAME
    if target_bin.is_file() and sha256_file(target_bin) == expected_bin_sha256:
        return target_bin

    directory.mkdir(parents=True, exist_ok=True)
    shared_archive = directory / archive_name
    if (
        shared_archive.is_file()
        and sha256_file(shared_archive) == expected_archive_sha256
    ):
        decompress_and_verify_archive(
            archive_path=shared_archive,
            target_path=target_bin,
            expected_archive_sha256=expected_archive_sha256,
            expected_bin_sha256=expected_bin_sha256,
        )
        verify_model_file(target_bin, expected_sha256=expected_bin_sha256)
        return target_bin

    # ダウンロード用アーカイブも一意名で扱い、並行呼び出しによる競合・誤削除を防ぐ。
    temp_archive: Path | None = None
    try:
        url = model_download_url(release=release, archive_name=archive_name)
        with (
            tempfile.NamedTemporaryFile(
                mode="wb",
                dir=directory,
                prefix=f".{archive_name}.",
                suffix=".download",
                delete=False,
            ) as dl_fd,
            urlopen(url, timeout=_DOWNLOAD_TIMEOUT_SECONDS) as response,
        ):
            temp_archive = Path(dl_fd.name)
            while chunk := response.read(_DOWNLOAD_CHUNK_BYTES):
                dl_fd.write(chunk)
        actual = sha256_file(temp_archive)
        if actual != expected_archive_sha256:
            raise ValueError(
                f"Downloaded Mecari archive SHA-256 mismatch: "
                f"expected {expected_archive_sha256[:12]}..., got {actual[:12]}..."
            )
        decompress_and_verify_archive(
            archive_path=temp_archive,
            target_path=target_bin,
            expected_archive_sha256=expected_archive_sha256,
            expected_bin_sha256=expected_bin_sha256,
        )
        if keep_archive:
            temp_archive.replace(shared_archive)
    finally:
        if temp_archive is not None:
            temp_archive.unlink(missing_ok=True)

    verify_model_file(target_bin, expected_sha256=expected_bin_sha256)
    return target_bin


def main() -> None:
    """CLIからモデル取得またはオフライン検証を実行する。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="モデルの配置先ディレクトリ")
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="ネットワーク取得せず既存mecari_prons_pitch.binのSHA-256だけを検証する",
    )
    parser.add_argument(
        "--keep-archive",
        action="store_true",
        help="取得した.bin.xzアーカイブを展開後も保持する",
    )
    args = parser.parse_args()
    if args.verify_only:
        verify_model_file(args.directory / MECARI_MODEL_FILENAME)
    else:
        prepare_model(args.directory, keep_archive=args.keep_archive)


if __name__ == "__main__":
    main()
