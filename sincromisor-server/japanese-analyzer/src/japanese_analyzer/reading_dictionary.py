"""既存の固有名詞辞書CSVを読み上げ用途（surface -> yomi）で安全に解決する。

契約の正本は documents/design/contracts/proper-noun-dictionary.md であり、
必須列 `surface,yomi` と任意列 `priority,category,enabled,ambiguous` を変えずに読む。
音声認識（yomi -> surface）と異なり読み上げ側では表記から読みへ置換するため、
`enabled=false` の除外、明示的な `ambiguous=true` 抑止、同一表記への複数読み
（同形異音語）の自動置換抑止、辞書未設定・読込失敗時の安全な空辞書動作をここに閉じる。
"""

import csv
import hashlib
import logging
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, replace
from pathlib import Path
from typing import ClassVar

from .voicevox_mora import hiragana_to_katakana

# 辞書未設定・読込失敗時にキャッシュ版識別子へ埋め込む固定トークン。
DICTIONARY_FINGERPRINT_NONE = "none"
# 辞書照合は数値規則が無効でも行うため、照合処理の版を辞書側で区別する。
_MATCH_VERSION = "v2"

_YOMI_DASH_TRANSLATION: dict[int, str] = str.maketrans(
    {
        "ｰ": "ー",
        "−": "ー",
        "－": "ー",
        "―": "ー",
        "‐": "ー",
        "-": "ー",
    }
)


@dataclass(frozen=True, slots=True)
class ReadingDictionaryEntry:
    """読み上げ置換の候補となる正規化済み辞書エントリ。

    `katakana_yomi` を保持することで、Mecariへ渡した際に「は/へ」などの仮名が
    助詞として誤読されるのを避け、カタカナ語として一貫した発音・アクセント予測を得る。
    """

    surface: str
    normalized_surface: str
    yomi: str
    katakana_yomi: str
    priority: int
    category: str | None
    enabled: bool
    ambiguous: bool
    source_line: int


@dataclass(frozen=True, slots=True)
class ReadingDictionaryStats:
    """辞書CSVの読込み結果を集計した診断情報。"""

    total_rows: int = 0
    active_entries: int = 0
    disabled_rows: int = 0
    suppressed_ambiguous_surfaces: int = 0
    skipped_rows: int = 0
    duplicate_rows: int = 0
    warning_count: int = 0


def normalize_reading_surface(surface: str) -> str:
    """照合用に表記をNFKC正規化し、前後空白を除く。"""
    return unicodedata.normalize("NFKC", surface).strip()


def normalize_reading_yomi(yomi: str) -> str:
    """読みをNFKC・長音統一したカタカナ列へ正規化する。"""
    normalized = unicodedata.normalize("NFKC", yomi).strip()
    normalized = "".join(normalized.split())
    normalized = normalized.translate(_YOMI_DASH_TRANSLATION)
    normalized = hiragana_to_katakana(normalized)
    kept: list[str] = []
    for char in normalized:
        if char == "ー" or "ァ" <= char <= "ヴ" or char == "ヶ":
            kept.append(char)
            continue
        category = unicodedata.category(char)
        if category.startswith(("P", "S")):
            continue
        kept.append(char)
    return "".join(kept)


def _is_supported_katakana_yomi(katakana_yomi: str) -> bool:
    """正規化後の読みがカタカナと長音だけで構成され、先頭が長音でないか検証する。"""
    if not katakana_yomi or katakana_yomi.startswith("ー"):
        return False
    return all(
        char == "ー" or "ァ" <= char <= "ヴ" or char == "ヶ" for char in katakana_yomi
    )


def _parse_priority(priority_text: str, line_no: int, warnings: list[str]) -> int:
    """priority列を整数として解釈し、不正時は警告を残して0へ倒す。"""
    if not priority_text:
        return 0
    try:
        return int(priority_text)
    except ValueError:
        warnings.append(f"line {line_no}: invalid priority; using 0")
        return 0


def _parse_bool(
    value: str | None,
    *,
    default: bool,
    field_name: str,
    line_no: int,
    warnings: list[str],
) -> bool:
    """真偽値列を大文字小文字無視で解釈し、不正値は警告のうえ既定値を使う。"""
    if value is None:
        return default
    normalized = value.strip().lower()
    if not normalized:
        return default
    if normalized in {"true", "1", "yes", "on"}:
        return True
    if normalized in {"false", "0", "no", "off"}:
        return False
    warnings.append(f"line {line_no}: invalid {field_name}; using {default}")
    return default


def _parse_row(
    row: dict[str, str | None],
    line_no: int,
    warnings: list[str],
) -> ReadingDictionaryEntry | None:
    """CSVの1行を検証して読み上げ辞書エントリへ変換する。不正行はNoneを返す。"""
    surface = (row.get("surface") or "").strip()
    yomi = (row.get("yomi") or "").strip()
    if not surface:
        warnings.append(f"line {line_no}: surface is empty")
        return None
    if not yomi:
        warnings.append(f"line {line_no}: yomi is empty")
        return None

    normalized_surface = normalize_reading_surface(surface)
    katakana_yomi = normalize_reading_yomi(yomi)
    if not normalized_surface or not _is_supported_katakana_yomi(katakana_yomi):
        warnings.append(f"line {line_no}: unsupported surface or yomi characters")
        return None

    priority = _parse_priority(
        (row.get("priority") or "").strip(),
        line_no=line_no,
        warnings=warnings,
    )
    enabled = _parse_bool(
        row.get("enabled"),
        default=True,
        field_name="enabled",
        line_no=line_no,
        warnings=warnings,
    )
    ambiguous = _parse_bool(
        row.get("ambiguous"),
        default=False,
        field_name="ambiguous",
        line_no=line_no,
        warnings=warnings,
    )
    category = (row.get("category") or "").strip() or None
    return ReadingDictionaryEntry(
        surface=surface,
        normalized_surface=normalized_surface,
        yomi=yomi,
        katakana_yomi=katakana_yomi,
        priority=priority,
        category=category,
        enabled=enabled,
        ambiguous=ambiguous,
        source_line=line_no,
    )


def _surface_lookup_key(normalized_surface: str) -> str:
    """ASCII表記は大文字小文字の揺れを吸収し、それ以外はNFKC表記そのままを鍵にする。"""
    if normalized_surface.isascii():
        return normalized_surface.casefold()
    return normalized_surface


def _resolve_active_entries(
    enabled_entries: list[ReadingDictionaryEntry],
    warnings: list[str],
) -> tuple[tuple[ReadingDictionaryEntry, ...], int, int]:
    """同一表記の重複・複数読み・曖昧語を整理し、自動置換してよいエントリだけを返す。

    同一表記に複数の異なる読みがある場合は同形異音語とみなし、過補正を避けるため
    自動置換を抑止してMecariの文脈予測へ委ねる。`ambiguous=true` 指定も同様に抑止する。
    """
    grouped: dict[str, list[ReadingDictionaryEntry]] = defaultdict(list)
    for entry in enabled_entries:
        grouped[_surface_lookup_key(entry.normalized_surface)].append(entry)

    active: list[ReadingDictionaryEntry] = []
    duplicate_rows = 0
    suppressed_ambiguous = 0

    for key, group in grouped.items():
        # 同一表記・同一読みの重複行は1件へ統合し、いずれかがambiguous=trueなら抑止側へ倒す。
        by_yomi: dict[str, ReadingDictionaryEntry] = {}
        for entry in group:
            existing = by_yomi.get(entry.katakana_yomi)
            if existing is None:
                by_yomi[entry.katakana_yomi] = entry
                continue
            duplicate_rows += 1
            warnings.append(
                f"line {entry.source_line}: duplicated surface/yomi entry skipped"
            )
            merged_priority = max(existing.priority, entry.priority)
            merged_ambiguous = existing.ambiguous or entry.ambiguous
            by_yomi[entry.katakana_yomi] = replace(
                existing, priority=merged_priority, ambiguous=merged_ambiguous
            )

        distinct = list(by_yomi.values())
        if len(distinct) > 1:
            suppressed_ambiguous += 1
            warnings.append(
                f"surface group {key!r} has multiple readings; suppressed auto override"
            )
            continue

        candidate = distinct[0]
        if candidate.ambiguous:
            suppressed_ambiguous += 1
            continue
        active.append(candidate)

    # 長い表記を優先して照合するため、文字数降順・優先度降順・表記昇順で固定する。
    active.sort(
        key=lambda item: (
            -len(item.normalized_surface),
            -item.priority,
            item.normalized_surface,
        )
    )
    return tuple(active), duplicate_rows, suppressed_ambiguous


@dataclass(frozen=True, slots=True)
class ReadingDictionary:
    """読み上げ用の固有名詞辞書とキャッシュ版識別子用フィンガープリントを保持する。"""

    active_entries: tuple[ReadingDictionaryEntry, ...]
    stats: ReadingDictionaryStats
    warnings: tuple[str, ...]
    fingerprint: str
    configured: bool
    source_path: Path | None = None

    REQUIRED_COLUMNS: ClassVar[frozenset[str]] = frozenset({"surface", "yomi"})

    @classmethod
    def empty(cls) -> ReadingDictionary:
        """辞書未設定時や読込失敗時に使う安全な空辞書を返す。"""
        return cls(
            active_entries=(),
            stats=ReadingDictionaryStats(),
            warnings=(),
            fingerprint=DICTIONARY_FINGERPRINT_NONE,
            configured=False,
            source_path=None,
        )

    @classmethod
    def from_entries(
        cls,
        entries: tuple[ReadingDictionaryEntry, ...] | list[ReadingDictionaryEntry],
    ) -> ReadingDictionary:
        """テストやプログラム組立て向けにエントリ列から辞書と版フィンガープリントを作る。"""
        warnings: list[str] = []
        enabled_entries = [entry for entry in entries if entry.enabled]
        disabled_rows = len(entries) - len(enabled_entries)
        active, duplicate_rows, suppressed = _resolve_active_entries(
            enabled_entries, warnings
        )
        hasher = hashlib.sha256(b"mem-dict-v1\n")
        for item in entries:
            row_sig = (
                f"{item.normalized_surface}\t{item.katakana_yomi}\t"
                f"{item.priority}\t{int(item.enabled)}\t{int(item.ambiguous)}\n"
            )
            hasher.update(row_sig.encode("utf-8"))
        stats = ReadingDictionaryStats(
            total_rows=len(entries),
            active_entries=len(active),
            disabled_rows=disabled_rows,
            suppressed_ambiguous_surfaces=suppressed,
            skipped_rows=duplicate_rows,
            duplicate_rows=duplicate_rows,
            warning_count=len(warnings),
        )
        return cls(
            active_entries=active,
            stats=stats,
            warnings=tuple(warnings),
            fingerprint=f"mem_{hasher.hexdigest()[:12]}_{_MATCH_VERSION}",
            configured=True,
            source_path=None,
        )

    @classmethod
    def load_from_csv(cls, csv_path: str | Path) -> ReadingDictionary:
        """固有名詞辞書CSVを読み、読み上げ用索引とファイル内容ベースの版識別子を作る。

        Raises:
            OSError: ファイルを開けない場合。
            ValueError: 必須列 `surface,yomi` が欠落している場合。
        """
        source_path = Path(csv_path)
        raw_bytes = source_path.read_bytes()
        # CSVの有無と内容変更（有効/無効切替や読み修正）が必ずキャッシュ版識別子へ反映されるようにする。
        digest = hashlib.sha256(raw_bytes).hexdigest()[:12]
        text_content = raw_bytes.decode("utf-8-sig")
        reader = csv.DictReader(text_content.splitlines())
        fieldnames = reader.fieldnames or []
        missing = cls.REQUIRED_COLUMNS - set(fieldnames)
        if missing:
            missing_text = ", ".join(sorted(missing))
            raise ValueError(
                f"Proper noun dictionary is missing required columns: {missing_text}"
            )

        warnings: list[str] = []
        enabled_entries: list[ReadingDictionaryEntry] = []
        total_rows = 0
        disabled_rows = 0
        skipped_rows = 0

        for line_no, row in enumerate(reader, start=2):
            total_rows += 1
            entry = _parse_row(row=row, line_no=line_no, warnings=warnings)
            if entry is None:
                skipped_rows += 1
                continue
            if not entry.enabled:
                disabled_rows += 1
                continue
            enabled_entries.append(entry)

        active, duplicate_rows, suppressed = _resolve_active_entries(
            enabled_entries, warnings
        )
        stats = ReadingDictionaryStats(
            total_rows=total_rows,
            active_entries=len(active),
            disabled_rows=disabled_rows,
            suppressed_ambiguous_surfaces=suppressed,
            skipped_rows=skipped_rows + duplicate_rows,
            duplicate_rows=duplicate_rows,
            warning_count=len(warnings),
        )
        return cls(
            active_entries=active,
            stats=stats,
            warnings=tuple(warnings),
            fingerprint=f"csv_{digest}_{_MATCH_VERSION}",
            configured=True,
            source_path=source_path,
        )

    @classmethod
    def load_from_csv_safe(
        cls,
        csv_path: str | Path | None,
        logger: logging.Logger,
    ) -> ReadingDictionary:
        """辞書未設定・読込失敗時は警告を残して空辞書で起動を継続する。"""
        if csv_path is None:
            return cls.empty()
        try:
            dictionary = cls.load_from_csv(csv_path)
        except (OSError, UnicodeDecodeError, ValueError) as error:
            logger.warning(
                {
                    "event": "reading_dictionary_load_failed",
                    "reason": type(error).__name__,
                }
            )
            return cls.empty()

        for warning_message in dictionary.warnings:
            logger.warning(
                {
                    "event": "reading_dictionary_warning",
                    "detail": warning_message,
                }
            )
        logger.info(
            {
                "event": "reading_dictionary_loaded",
                "fingerprint": dictionary.fingerprint,
                "total_rows": dictionary.stats.total_rows,
                "active_entries": dictionary.stats.active_entries,
                "disabled_rows": dictionary.stats.disabled_rows,
                "suppressed_ambiguous": dictionary.stats.suppressed_ambiguous_surfaces,
                "skipped_rows": dictionary.stats.skipped_rows,
            }
        )
        return dictionary
