"""Mecariモデル資材のSHA-256検証・XZ展開・改ざん検知を確認する。"""

import hashlib
import lzma
from pathlib import Path

import pytest
from japanese_analyzer.mecari.assets import (
    MECARI_MODEL_FILENAME,
    decompress_and_verify_archive,
    prepare_model,
    sha256_file,
    verify_model_file,
)


def test_verify_and_decompress_model_roundtrip(tmp_path: Path):
    raw_bytes = b"MJLL" + b"\x01\x02\x03\x04" * 256
    archive_bytes = lzma.compress(raw_bytes)
    raw_sha = hashlib.sha256(raw_bytes).hexdigest()
    archive_sha = hashlib.sha256(archive_bytes).hexdigest()

    archive_path = tmp_path / "mecari_prons_pitch.bin.xz"
    archive_path.write_bytes(archive_bytes)
    target_path = tmp_path / MECARI_MODEL_FILENAME

    out = decompress_and_verify_archive(
        archive_path=archive_path,
        target_path=target_path,
        expected_archive_sha256=archive_sha,
        expected_bin_sha256=raw_sha,
    )
    assert out == target_path
    assert target_path.read_bytes() == raw_bytes
    assert sha256_file(target_path) == raw_sha
    verify_model_file(target_path, expected_sha256=raw_sha)

    # すでに検証済みファイルがある場合はネットワークを使わずそのまま返す。
    reused = prepare_model(
        tmp_path,
        expected_archive_sha256=archive_sha,
        expected_bin_sha256=raw_sha,
    )
    assert reused == target_path


def test_verify_and_decompress_rejects_missing_or_corrupt_files(tmp_path: Path):
    missing = tmp_path / MECARI_MODEL_FILENAME
    with pytest.raises(FileNotFoundError):
        verify_model_file(missing, expected_sha256="0" * 64)

    missing.write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="SHA-256 mismatch"):
        verify_model_file(missing, expected_sha256="0" * 64)

    archive_path = tmp_path / "bad.bin.xz"
    archive_bytes = lzma.compress(b"small-payload")
    archive_path.write_bytes(archive_bytes)
    archive_sha = hashlib.sha256(archive_bytes).hexdigest()

    with pytest.raises(ValueError, match="archive SHA-256 mismatch"):
        decompress_and_verify_archive(
            archive_path=archive_path,
            target_path=tmp_path / "out.bin",
            expected_archive_sha256="f" * 64,
            expected_bin_sha256="0" * 64,
        )

    with pytest.raises(ValueError, match="exceeded size limit"):
        decompress_and_verify_archive(
            archive_path=archive_path,
            target_path=tmp_path / "out.bin",
            expected_archive_sha256=archive_sha,
            expected_bin_sha256="0" * 64,
            max_decompressed_bytes=4,
        )
    assert not (tmp_path / "out.bin").exists()


def test_concurrent_prepare_model_from_shared_archive(tmp_path: Path):
    """複数スレッドから同じアーカイブを同時展開しても一時ファイル競合で失敗しない。"""
    from concurrent.futures import ThreadPoolExecutor

    raw_bytes = b"MJLL" + b"\x05\x06\x07\x08" * 1024
    archive_bytes = lzma.compress(raw_bytes)
    raw_sha = hashlib.sha256(raw_bytes).hexdigest()
    archive_sha = hashlib.sha256(archive_bytes).hexdigest()

    (tmp_path / "mecari_prons_pitch.bin.xz").write_bytes(archive_bytes)

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(
            pool.map(
                lambda _: prepare_model(
                    tmp_path,
                    expected_archive_sha256=archive_sha,
                    expected_bin_sha256=raw_sha,
                ),
                range(4),
            )
        )
    assert all(p == tmp_path / MECARI_MODEL_FILENAME for p in results)
    verify_model_file(tmp_path / MECARI_MODEL_FILENAME, expected_sha256=raw_sha)
