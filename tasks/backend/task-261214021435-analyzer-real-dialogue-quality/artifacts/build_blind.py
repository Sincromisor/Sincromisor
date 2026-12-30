"""機械比較の差分から同一WAVを除いた無作為A/B試聴パッケージを作る。"""

import csv
import logging
import os
import secrets
import shutil
import wave
from pathlib import Path
from typing import Literal

from evaluate import SUMMARY, Result, Summary, collect
from experiment import CONTROL, OUT, RATE, Condition, load_cases, pcm, sha256, stem
from pydantic import BaseModel

LOGGER = logging.getLogger(__name__)
# 連続トラックは同じ文のA/Bを0.5秒、次の文との間を2秒空ける。
GAP = {"A": RATE // 2, "B": RATE * 2}
KEY_FIELDS = [
    "pair_id",
    "number",
    "style",
    "comparison",
    "category",
    "a_condition",
    "b_condition",
    "a_sha256",
    "b_sha256",
    "a_frame",
    "b_frame",
]
RATING_FIXED = ["対ID", "入力", "スタイル", "A開始秒", "B開始秒"]
RATING_CHOICES = ["読み", "アクセント", "無声化", "間", "疑問文末", "自然さ"]
RATING_FIELDS = [*RATING_FIXED, *RATING_CHOICES, "備考"]
type Comparison = Literal["standard-adjusted", "direct"]
type Category = Literal["読みの変化", "同じ読み・音声差"]


class Candidate(BaseModel):
    """すでに原本照合された比較対象。leftは比較元、rightはMecari調整あり。"""

    left: Result
    right: Result
    category: Category


class PairKey(BaseModel):
    """聴取者から分離するA/B順、方式名、原本ハッシュ、開始フレーム。"""

    pair_id: str
    number: str
    style: int
    comparison: Comparison
    category: Category
    a_condition: Condition
    b_condition: Condition
    a_sha256: str
    b_sha256: str
    a_frame: int
    b_frame: int


def candidates(summary: Summary) -> list[Candidate]:
    """読みの変化と読みが同じ音声差を抽出し、代替および同一WAVを除外する。"""
    lookup = {(r.style, r.number, r.condition): r for r in summary.results}
    selected: list[Candidate] = []
    for right in summary.results:
        if (
            right.condition != "mecari-adjusted"
            or right.number == CONTROL
            or right.fallback
        ):
            continue
        for comparison in ("standard-adjusted", "direct"):
            left = lookup[right.style, right.number, comparison]
            if left.fallback or left.sha256 == right.sha256:
                continue
            if left.reading != right.reading:
                selected.append(
                    Candidate(left=left, right=right, category="読みの変化")
                )
            elif comparison == "standard-adjusted":
                selected.append(
                    Candidate(left=left, right=right, category="同じ読み・音声差")
                )
    if len({item.left.style for item in selected}) < 2:
        raise ValueError("Fewer than two styles have eligible differing WAV pairs")
    if {item.category for item in selected} != {"読みの変化", "同じ読み・音声差"}:
        raise ValueError(
            "Both reading-change and same-reading audio differences are required"
        )
    return selected


def verified_summary(folder: Path = OUT, summary_path: Path = SUMMARY) -> Summary:
    """公開集計と非公開原本を再照合し、古い集計からの抽出を防ぐ。"""
    saved = Summary.model_validate_json(summary_path.read_bytes())
    actual = collect(folder)
    if saved != actual:
        raise ValueError("Evaluation summary does not match synthesis records")
    return actual


def _source(folder: Path, item: Result) -> Path:
    path = stem(folder, item.style, item.number, item.condition).with_suffix(".wav")
    if sha256(path) != item.sha256:
        raise ValueError("Original WAV SHA-256 mismatch")
    return path


def _fixed_rating(key: PairKey, text: str) -> dict[str, str]:
    return {
        "対ID": key.pair_id,
        "入力": text,
        "スタイル": str(key.style),
        "A開始秒": f"{key.a_frame / RATE:.6f}",
        "B開始秒": f"{key.b_frame / RATE:.6f}",
    }


def read_keys(path: Path) -> list[PairKey]:
    """方式対応表を読み込み、列と各行の型を検証する。"""
    with path.open(encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file)
        if reader.fieldnames != KEY_FIELDS:
            raise ValueError("Invalid blind key columns")
        return [PairKey.model_validate(row) for row in reader]


def verify_package(
    folder: Path, selected: list[Candidate], keys: list[PairKey]
) -> None:
    """全選出対が重複なく存在し、原本・個別音声・連続トラックが一致することを検証する。

    WAV同一ペアが一つでも存在すれば、聴取または回答集計を中止する。
    """
    expected = {(c.left.style, c.left.number, c.left.condition): c for c in selected}
    seen: set[tuple[int, str, Condition]] = set()
    pair_ids: set[str] = set()
    track_path = folder / "blind/pairs.wav"
    with wave.open(str(track_path), "rb") as track:
        if (track.getframerate(), track.getnchannels(), track.getsampwidth()) != (
            RATE,
            1,
            2,
        ):
            raise ValueError("Invalid listening track format")
        for index, key in enumerate(keys, 1):
            identity = (key.style, key.number, key.comparison)
            candidate = expected.get(identity)
            if (
                candidate is None
                or identity in seen
                or key.pair_id != f"{index:04}"
                or key.pair_id in pair_ids
            ):
                raise ValueError("Unknown or duplicate blind pair")
            seen.add(identity)
            pair_ids.add(key.pair_id)
            if key.category != candidate.category or {
                key.a_condition,
                key.b_condition,
            } != {candidate.left.condition, candidate.right.condition}:
                raise ValueError("Invalid pair mapping")
            by_mode = {
                item.condition: item for item in (candidate.left, candidate.right)
            }
            digests: list[str] = []
            for label, condition, recorded_hash, frame in (
                ("A", key.a_condition, key.a_sha256, key.a_frame),
                ("B", key.b_condition, key.b_sha256, key.b_frame),
            ):
                original = _source(folder, by_mode[condition])
                copy = folder / "blind/pairs" / f"{key.pair_id}_{label}.wav"
                digest = sha256(copy)
                if digest != recorded_hash or digest != sha256(original):
                    raise ValueError("Blind WAV differs from original or key")
                digests.append(digest)
                data = pcm(copy)
                if track.tell() != frame or track.readframes(len(data) // 2) != data:
                    raise ValueError("Listening track content or start frame mismatch")
                if track.readframes(GAP[label]) != b"\0\0" * GAP[label]:
                    raise ValueError("Listening track gap mismatch")
            if digests[0] == digests[1]:
                raise ValueError("Identical WAV pair in blind package")
        if track.tell() != track.getnframes():
            raise ValueError("Unexpected trailing listening track audio")
    if seen != expected.keys() or {
        path.name for path in (folder / "blind/pairs").glob("*.wav")
    } != {f"{pair_id}_{label}.wav" for pair_id in pair_ids for label in ("A", "B")}:
        raise ValueError("Missing or unexpected blind pairs")


def build(summary: Summary, folder: Path = OUT) -> None:
    """原本のSHA-256を生成前後で検証し、方式名を伏せた試聴資料を保存する。"""
    selected = candidates(summary)
    blind = folder / "blind"
    key_path = folder / "blind-key.csv"
    hash_path = folder / "blind-track.sha256"
    if blind.exists() or key_path.exists() or hash_path.exists():
        raise FileExistsError("Blind package already exists")
    # 事前照合。集計上のSHAが異なっていても実ファイルが同じなら生成を拒否する。
    for item in selected:
        if sha256(_source(folder, item.left)) == sha256(_source(folder, item.right)):
            raise ValueError("Identical source WAV pair")
    secrets.SystemRandom().shuffle(selected)
    (blind / "pairs").mkdir(parents=True)
    case_text = {case.number: case.text for case in load_cases()}
    keys: list[PairKey] = []
    with wave.open(str(blind / "pairs.wav"), "wb") as track:
        track.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        for index, item in enumerate(selected, 1):
            pair_id = f"{index:04}"
            order = [item.left, item.right]
            secrets.SystemRandom().shuffle(order)
            frames: list[int] = []
            for label, result in zip(("A", "B"), order, strict=True):
                copy = blind / "pairs" / f"{pair_id}_{label}.wav"
                shutil.copyfile(_source(folder, result), copy)
                frames.append(track.tell())
                track.writeframes(pcm(copy))
                track.writeframes(b"\0\0" * GAP[label])
            comparison = item.left.condition
            if comparison not in ("direct", "standard-adjusted"):
                raise ValueError("Invalid blind comparison")
            keys.append(
                PairKey(
                    pair_id=pair_id,
                    number=item.left.number,
                    style=item.left.style,
                    comparison=comparison,
                    category=item.category,
                    a_condition=order[0].condition,
                    b_condition=order[1].condition,
                    a_sha256=order[0].sha256,
                    b_sha256=order[1].sha256,
                    a_frame=frames[0],
                    b_frame=frames[1],
                )
            )
    # 検証に失敗したパッケージには対応表・回答用紙を発行しない。
    verify_package(folder, selected, keys)
    with key_path.open("x", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=KEY_FIELDS)
        writer.writeheader()
        writer.writerows(key.model_dump() for key in keys)
    with (blind / "ratings.csv").open("x", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=RATING_FIELDS)
        writer.writeheader()
        writer.writerows(_fixed_rating(key, case_text[key.number]) for key in keys)
    hash_path.write_text(sha256(blind / "pairs.wav") + "\n", encoding="utf-8")
    LOGGER.info("Verified blind pairs: %s; identical pairs: 0", len(keys))


def main() -> None:
    """非公開原本と公開集計を再照合して試聴資料を作る。"""
    os.umask(0o077)
    build(verified_summary())


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
