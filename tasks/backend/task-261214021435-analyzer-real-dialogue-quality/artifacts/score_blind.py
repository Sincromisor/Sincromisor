"""聴取回答と方式対応表・音声原本を照合し、方式別の投票数を集計する。"""

import argparse
import csv
import json
import logging
import os
from collections import Counter
from pathlib import Path

from build_blind import (
    RATING_CHOICES,
    RATING_FIELDS,
    RATING_FIXED,
    PairKey,
    candidates,
    read_keys,
    verified_summary,
    verify_package,
)
from experiment import OUT, RATE, load_cases, sha256

LOGGER = logging.getLogger(__name__)
CHOICES = {"A", "B", "差なし", "判断保留", "対象外"}


def score(folder: Path, ratings_path: Path, keys: list[PairKey]) -> dict[str, object]:
    """固定欄と全回答を検証し、比較方式・スタイル・選出分類ごとに投票を集計する。"""
    case_text = {case.number: case.text for case in load_cases()}
    by_id = {key.pair_id: key for key in keys}
    seen: set[str] = set()
    votes: dict[tuple[str, int, str, str], Counter[str]] = {}
    with ratings_path.open(encoding="utf-8-sig", newline="") as file:
        reader = csv.DictReader(file)
        if reader.fieldnames != RATING_FIELDS:
            raise ValueError("Invalid ratings columns")
        for row in reader:
            if None in row or any(row[col] is None for col in RATING_FIELDS):
                raise ValueError("Invalid ratings row")
            pair_id = row["対ID"]
            key = by_id.get(pair_id)
            if key is None or pair_id in seen:
                raise ValueError("Unknown or duplicate rating ID")
            seen.add(pair_id)
            expected_fixed = [
                key.pair_id,
                case_text[key.number],
                str(key.style),
                f"{key.a_frame / RATE:.6f}",
                f"{key.b_frame / RATE:.6f}",
            ]
            if [row[field] for field in RATING_FIXED] != expected_fixed:
                raise ValueError("Rating fixed fields mismatch")
            for field in RATING_CHOICES:
                answer = row[field].strip()
                if answer not in CHOICES:
                    raise ValueError(f"Missing or invalid rating: {pair_id} {field}")
                choice = {"A": key.a_condition, "B": key.b_condition}.get(
                    answer, answer
                )
                group = (key.comparison, key.style, key.category, field)
                votes.setdefault(group, Counter())[choice] += 1
    if seen != by_id.keys():
        raise ValueError("Missing rating rows")
    return {
        "pair_count": len(keys),
        "identical_pairs": 0,
        "ratings_sha256": sha256(ratings_path),
        "key_sha256": sha256(folder / "blind-key.csv"),
        "track_sha256": sha256(folder / "blind/pairs.wav"),
        "votes": [
            {
                "comparison": comparison,
                "style": style,
                "category": category,
                "criterion": field,
                "counts": dict(counts),
            }
            for (comparison, style, category, field), counts in sorted(votes.items())
        ],
    }


def main(ratings: Path) -> None:
    """回答が完成してから対応表と連続トラックを再検証し、集計を非公開保存する。"""
    os.umask(0o077)
    summary = verified_summary()
    keys = read_keys(OUT / "blind-key.csv")
    verify_package(OUT, candidates(summary), keys)
    if (
        sha256(OUT / "blind/pairs.wav")
        != (OUT / "blind-track.sha256").read_text(encoding="utf-8").strip()
    ):
        raise ValueError("Listening track SHA-256 mismatch")
    result = score(OUT, ratings, keys)
    output = OUT / f"blind-score-{sha256(ratings)[:16]}.json"
    with output.open("x", encoding="utf-8") as file:
        json.dump(result, file, ensure_ascii=False, indent=2)
        file.write("\n")
    LOGGER.info("Scored ratings: %s", output.name)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ratings", type=Path, default=OUT / "blind/ratings.csv")
    main(parser.parse_args().ratings)
