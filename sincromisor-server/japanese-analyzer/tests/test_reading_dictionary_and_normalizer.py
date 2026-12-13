"""固有名詞辞書の読み上げ適用方針と数値・記号調整規則の切り分けを検証する。"""

import hashlib
import logging
from pathlib import Path

import pytest
from japanese_analyzer.reading_dictionary import (
    DICTIONARY_FINGERPRINT_NONE,
    ReadingDictionary,
)
from japanese_analyzer.text_normalizer import prepare_reading_text

REPO_ROOT = Path(__file__).resolve().parents[3]
PROPER_NOUNS_FIXTURE = (
    REPO_ROOT
    / "sincromisor-server"
    / "speech-recognizer-nemo"
    / "tests"
    / "fixtures"
    / "proper_nouns.csv"
)


def test_load_existing_proper_noun_csv_contract_and_ambiguous_suppression():
    dictionary = ReadingDictionary.load_from_csv(PROPER_NOUNS_FIXTURE)

    assert dictionary.configured is True
    assert dictionary.fingerprint.startswith("csv_")
    # Sincromisor は一意かつ ambiguous=false で有効、タブンネ/たぶんねは ambiguous=true で抑止。
    active_surfaces = [entry.surface for entry in dictionary.active_entries]
    assert active_surfaces == ["Sincromisor"]
    assert dictionary.active_entries[0].katakana_yomi == "シンクロミソール"
    assert dictionary.stats.suppressed_ambiguous_surfaces == 2


def test_dictionary_excludes_disabled_and_suppresses_multi_reading_and_tracks_fingerprint(
    tmp_path: Path,
):
    csv_path = tmp_path / "dict.csv"
    csv_path.write_text(
        "surface,yomi,priority,category,enabled,ambiguous,extra_col\n"
        "Sincromisor,しんくろみそーる,200,product,true,false,ignored\n"
        "DisabledWord,むこうご,100,test,false,false,ignored\n"
        "日本,にほん,100,place,true,false,ignored\n"
        "日本,にっぽん,50,place,true,false,ignored\n"
        "DupWord,だぶる,10,test,true,false,ignored\n"
        "DupWord,ダブルー,20,test,true,false,ignored\n"
        "ExactDup,いっち,10,test,true,false,ignored\n"
        "ExactDup,イッチ,20,test,true,false,ignored\n"
        ",からひょうき,10,test,true,false,ignored\n"
        "BadYomi,abc123,10,test,true,false,ignored\n",
        encoding="utf-8",
    )

    loaded = ReadingDictionary.load_from_csv(csv_path)
    active_map = {entry.surface: entry.katakana_yomi for entry in loaded.active_entries}
    assert active_map == {
        "Sincromisor": "シンクロミソール",
        "ExactDup": "イッチ",
    }
    assert loaded.stats.disabled_rows == 1
    assert loaded.stats.suppressed_ambiguous_surfaces == 2  # 日本, DupWord
    assert loaded.stats.duplicate_rows == 1
    assert loaded.stats.skipped_rows >= 3

    # 未設定 -> CSV設定済み -> CSV内容変更 のすべてでフィンガープリントが変化する。
    empty_dict = ReadingDictionary.empty()
    assert empty_dict.fingerprint == DICTIONARY_FINGERPRINT_NONE
    assert loaded.fingerprint != empty_dict.fingerprint

    csv_path.write_text(
        "surface,yomi,enabled\nSincromisor,しんくろみそーる,false\n",
        encoding="utf-8",
    )
    updated = ReadingDictionary.load_from_csv(csv_path)
    assert updated.active_entries == ()
    assert updated.fingerprint != loaded.fingerprint
    assert updated.fingerprint != DICTIONARY_FINGERPRINT_NONE


def test_dictionary_missing_required_columns_and_safe_loader(tmp_path: Path):
    broken = tmp_path / "broken.csv"
    broken.write_text(
        "surface,reading\nSincromisor,しんくろみそーる\n", encoding="utf-8"
    )

    with pytest.raises(ValueError, match="missing required columns"):
        ReadingDictionary.load_from_csv(broken)

    logger = logging.getLogger("test.reading_dictionary")
    assert ReadingDictionary.load_from_csv_safe(None, logger).fingerprint == "none"
    assert (
        ReadingDictionary.load_from_csv_safe(
            tmp_path / "missing.csv", logger
        ).fingerprint
        == "none"
    )
    assert ReadingDictionary.load_from_csv_safe(broken, logger).fingerprint == "none"


def test_prepare_reading_text_preserves_original_and_separates_dictionary_from_rules():
    dictionary = ReadingDictionary.load_from_csv(PROPER_NOUNS_FIXTURE)

    # 辞書適用（大文字小文字揺れ・全角英数を含み、部分英単語境界は誤置換しない）。
    prep_dict = prepare_reading_text(
        "SincromisorとsincromisorとMySincromisorX",
        dictionary=dictionary,
    )
    assert prep_dict.original_text == "SincromisorとsincromisorとMySincromisorX"
    assert (
        prep_dict.reading_text == "シンクロミソールとシンクロミソールとMySincromisorX"
    )
    assert prep_dict.dictionary_applied_count == 2
    assert prep_dict.normalization_applied_count == 0
    assert prep_dict.adjustments[0].original_surface == "Sincromisor"
    assert prep_dict.adjustments[0].original_start == 0
    assert prep_dict.adjustments[0].original_end == len("Sincromisor")

    # 数値・記号規則の作用と、文脈なしの保護。
    assert prepare_reading_text("14:30に集合です。").reading_text == "14:30に集合です。"
    assert prepare_reading_text("14:30に集合です。").adjustments == ()

    frac = prepare_reading_text("ケーキを3/4食べた")
    assert frac.original_text == "ケーキを3/4食べた"
    assert frac.reading_text == "ケーキを4分の3食べた"
    assert [item.rule_id for item in frac.adjustments] == ["fraction_slash"]

    date = prepare_reading_text("3/4に会議がある")
    assert date.reading_text == "3月4日に会議がある"
    assert [item.rule_id for item in date.adjustments] == ["date_slash"]

    # 文脈のない裸の3/4や3要素日付・英字スラッシュはMecariへそのまま渡す。
    assert prepare_reading_text("3/4").reading_text == "3/4"
    assert prepare_reading_text("2026/12/13").reading_text == "2026/12/13"
    assert prepare_reading_text("A/Bテスト").reading_text == "A/Bテスト"

    # 負号と温度記号。
    neg_temp = prepare_reading_text("気温は-3℃です。")
    assert neg_temp.reading_text == "気温はマイナス3℃です。"
    assert [item.rule_id for item in neg_temp.adjustments] == ["negative_number"]

    neg_ascii_c = prepare_reading_text("-3°C")
    assert neg_ascii_c.reading_text == "マイナス3℃"
    assert [item.rule_id for item in neg_ascii_c.adjustments] == [
        "negative_number",
        "temperature_unit",
    ]

    # 日付ハイフンや型番ハイフンは負号へ誤変換しない。
    assert prepare_reading_text("2026-12-13").reading_text == "2026-12-13"
    assert prepare_reading_text("UTF-8").reading_text == "UTF-8"
    assert prepare_reading_text("3-4人").reading_text == "3-4人"

    # 規則無効時は辞書のみ作用し、Mecari単独評価と切り分けられる。
    disabled = prepare_reading_text(
        "Sincromisorでケーキを3/4食べて気温は-3℃",
        dictionary=dictionary,
        enable_normalization_rules=False,
    )
    assert disabled.reading_text == "シンクロミソールでケーキを3/4食べて気温は-3℃"
    assert disabled.dictionary_applied_count == 1
    assert disabled.normalization_applied_count == 0


def test_dictionary_takes_precedence_over_normalization_rules(tmp_path: Path):
    csv_path = tmp_path / "override.csv"
    csv_path.write_text("surface,yomi\n-3℃,れいかさんど\n", encoding="utf-8")
    dictionary = ReadingDictionary.load_from_csv(csv_path)

    result = prepare_reading_text("外は-3℃です", dictionary=dictionary)
    assert result.reading_text == "外はレイカサンドです"
    assert result.dictionary_applied_count == 1
    assert result.normalization_applied_count == 0


def test_remaining_fraction_before_change_of_state():
    """日付にも見える真分数は量の変化が読み取れる場合に日付より優先する。"""
    original = "残りは3/4になった。"
    result = prepare_reading_text(original)
    assert result.original_text == original
    assert result.reading_text == "残りは4分の3になった。"
    assert [item.rule_id for item in result.adjustments] == ["fraction_slash"]
    assert (
        prepare_reading_text("残量が１／２になります").reading_text
        == "残量が2分の1になります"
    )
    assert (
        prepare_reading_text("会議は3/4になった。").reading_text
        == "会議は3月4日になった。"
    )
    assert prepare_reading_text("残りは3/4に届く").reading_text == "残りは3月4日に届く"
    assert (
        prepare_reading_text("残りは3/1になった").reading_text == "残りは3月1日になった"
    )
    assert (
        prepare_reading_text(original, enable_normalization_rules=False).reading_text
        == original
    )


@pytest.mark.parametrize(
    ("original", "reading"),
    [
        ("進捗は3/4になった。", "進捗は4分の3になった。"),
        ("容量の3/4になった。", "容量の4分の3になった。"),
        ("3/4に減った。", "4分の3に減った。"),
        ("確率は1/2です。", "確率は2分の1です。"),
        ("3/4(水)に実施", "3月4日(水)に実施"),
        ("気温は-3.5℃です。", "気温はマイナス3.5℃です。"),
        ("（−３）", "（マイナス３）"),
    ],
)
def test_quantity_date_and_sign(original: str, reading: str) -> None:
    assert prepare_reading_text(original).reading_text == reading


@pytest.mark.parametrize(
    "text",
    [
        "フェーズ-2",
        "レベル-3",
        "チャプター-1",
        "東京-大阪間",
        "14:30-15:00",
        "型番-１２",
    ],
)
def test_hyphen_is_not_a_sign(text: str) -> None:
    assert prepare_reading_text(text).adjustments == ()


def test_dictionary_keeps_original_offsets_after_unicode_expansion() -> None:
    dictionary = ReadingDictionary.load_from_csv(PROPER_NOUNS_FIXTURE)
    digest = hashlib.sha256(PROPER_NOUNS_FIXTURE.read_bytes()).hexdigest()[:12]
    assert dictionary.fingerprint == f"csv_{digest}_v2"
    original = "ß ＳｉｎｃｒｏｍｉｓｏｒとİSincromisor、MySincromisor"
    result = prepare_reading_text(
        original, dictionary=dictionary, enable_normalization_rules=False
    )
    assert result.reading_text == "ß シンクロミソールとİシンクロミソール、MySincromisor"
    assert [(a.original_start, a.original_end) for a in result.adjustments] == [
        (2, 13),
        (15, 26),
    ]


def test_dictionary_only_matches_whole_original_characters(tmp_path: Path) -> None:
    csv = tmp_path / "dict.csv"
    csv.write_text("surface,yomi\n株式,かぶしき\n会社,かいしゃ\n", encoding="utf-8")
    dictionary = ReadingDictionary.load_from_csv(csv)
    result = prepare_reading_text("㍿と会社", dictionary=dictionary)
    assert result.reading_text == "㍿とカイシャ"


def test_oversized_slash_numbers_do_not_cancel_other_adjustments() -> None:
    digits = "９" * 4500
    prefix = f"{digits}/2と1/{digits}。"
    text = prefix + "3/4に会議。気温は-3℃"
    assert (
        prepare_reading_text(text).reading_text
        == prefix + "3月4日に会議。気温はマイナス3℃"
    )
    assert (
        prepare_reading_text(text, mode="voicevox").reading_text
        == prefix + "3月4日に会議。気温はマイナス3度"
    )
