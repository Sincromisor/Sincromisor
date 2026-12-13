"""原文を表示用に保持したまま、読み上げ用の辞書優先置換と数値・記号調整を行う。

処理順は「固有名詞辞書の優先適用 -> 保護範囲外への数値・記号調整規則」に固定する。
すべての置換箇所を原文オフセット付きで記録するため、後続の品質評価では
辞書・調整規則が作用した箇所とMecari単独予測の箇所を機械的に切り分けられる。
"""

import re
import unicodedata
from dataclasses import dataclass
from typing import Literal

from .reading_dictionary import ReadingDictionary

# 数値・記号調整規則の版識別子。規則を追加・変更したときはこの値を更新する。
NORMALIZATION_RULES_VERSION = "r2"

type AdjustmentSource = Literal["dictionary", "normalization"]

# 温度記号 `°C` / `゜C`（全角含む）を `℃` へ揃え、Mecariが「どしー」と読むのを防ぐ。
_TEMP_UNIT_PATTERN = re.compile(r"[°゜][CＣ]")
# 文中の負号（例: 気温は-3℃です）がMecariで空発音(∅)になるのを防ぐ。
# 直前が英数字でない場合だけ負号とみなし、日付(2026-12-13)や型番(UTF-8)は触らない。
_NEGATIVE_NUMBER_PATTERN = re.compile(
    r"(?<![0-9A-Za-z０-９Ａ-Ｚａ-ｚ])[-−－](?=[0-9０-９])"
)
# 2要素の整数スラッシュ（例: 3/4, 1/2）。3要素の日付(2026/12/13)は対象外とする。
_SLASH_NUMBER_PATTERN = re.compile(
    r"(?<![0-9０-９/／])([0-9０-９]+)[/／]([0-9０-９]+)(?![0-9０-９/／])"
)
# 日付・分数それぞれの明確な前後文脈。文脈のない裸の「3/4」はMecariへ委ねる。
_DATE_SUFFIX_PATTERN = re.compile(
    r"^(?:\s*[(（][月火水木金土日][)）]|に|から|まで|付|時点|現在|予定|締切)"
)
_FRACTION_PREFIX_PATTERN = re.compile(r"(?:を|約|ほぼ|およそ|ちょうど)$")
_FRACTION_SUFFIX_PATTERN = re.compile(
    r"^(?:カップ|ほど|くらい|ぐらい|程度|以上|以下|未満|拍子|食べ|飲|残|減|増|割)"
)


@dataclass(frozen=True, slots=True)
class AppliedAdjustment:
    """原文の1区間に対して適用された辞書置換または調整規則の記録。"""

    source: AdjustmentSource
    rule_id: str
    original_start: int
    original_end: int
    original_surface: str
    replacement: str


@dataclass(frozen=True, slots=True)
class ReadingPreparationResult:
    """読み上げ前処理の結果。原文は変更せず保持し、調整記録を添えて返す。"""

    original_text: str
    reading_text: str
    adjustments: tuple[AppliedAdjustment, ...]
    rules_enabled: bool

    @property
    def dictionary_applied_count(self) -> int:
        """辞書によって置換された箇所の件数を返す。"""
        return sum(1 for item in self.adjustments if item.source == "dictionary")

    @property
    def normalization_applied_count(self) -> int:
        """数値・記号調整規則によって置換された箇所の件数を返す。"""
        return sum(1 for item in self.adjustments if item.source == "normalization")


def _is_ascii_word_char(char: str) -> bool:
    """ASCII英数字・アンダースコアか判定し、部分一致による誤置換を防ぐ。"""
    return char.isascii() and (char.isalnum() or char == "_")


def _find_dictionary_matches(
    text: str,
    dictionary: ReadingDictionary,
) -> list[AppliedAdjustment]:
    """原文上で固有名詞辞書の最長一致箇所を重なりなく抽出する。"""
    if not dictionary.active_entries:
        return []

    # 1文字単位でNFKC対応表を保ち、全角英数を含む表記でも原文の正確な文字範囲を返す。
    norm_chars: list[str] = []
    char_orig_start: list[int] = []
    char_orig_end: list[int] = []
    for idx, ch in enumerate(text):
        nfkc = unicodedata.normalize("NFKC", ch)
        for nch in nfkc:
            norm_chars.append(nch)
            char_orig_start.append(idx)
            char_orig_end.append(idx + 1)

    norm_text = "".join(norm_chars)
    folded_text = norm_text.casefold()
    occupied = [False] * len(norm_text)
    matches: list[AppliedAdjustment] = []

    for entry in dictionary.active_entries:
        target = entry.normalized_surface
        is_ascii = target.isascii()
        haystack = folded_text if is_ascii else norm_text
        needle = target.casefold() if is_ascii else target
        search_from = 0
        while True:
            pos = haystack.find(needle, search_from)
            if pos == -1:
                break
            end = pos + len(needle)
            search_from = pos + 1
            if any(occupied[pos:end]):
                continue
            if is_ascii:
                if pos > 0 and _is_ascii_word_char(norm_text[pos - 1]):
                    continue
                if end < len(norm_text) and _is_ascii_word_char(norm_text[end]):
                    continue
            for i in range(pos, end):
                occupied[i] = True
            orig_start = char_orig_start[pos]
            orig_end = char_orig_end[end - 1]
            matches.append(
                AppliedAdjustment(
                    source="dictionary",
                    rule_id=f"dict:{entry.normalized_surface}",
                    original_start=orig_start,
                    original_end=orig_end,
                    original_surface=text[orig_start:orig_end],
                    replacement=entry.katakana_yomi,
                )
            )

    matches.sort(key=lambda item: item.original_start)
    return matches


def _apply_slash_rules_on_span(
    full_text: str,
    span_start: int,
    span_end: int,
) -> list[AppliedAdjustment]:
    """未保護区間内の `m/n` を前後文脈から日付または分数へ明示的に正規化する。"""
    segment = full_text[span_start:span_end]
    adjustments: list[AppliedAdjustment] = []
    for match in _SLASH_NUMBER_PATTERN.finditer(segment):
        abs_start = span_start + match.start()
        abs_end = span_start + match.end()
        left_digits = unicodedata.normalize("NFKC", match.group(1))
        right_digits = unicodedata.normalize("NFKC", match.group(2))
        left_num = int(left_digits)
        right_num = int(right_digits)
        before_context = full_text[max(0, abs_start - 8) : abs_start]
        after_context = full_text[abs_end : min(len(full_text), abs_end + 8)]

        # 「に」だけでは日付と割合の変化を区別できない。残量と変化の両方が
        # 明示された真分数だけを優先し、「会議は3/4になった」は日付のままにする。
        remaining_fraction = (
            0 < left_num < right_num
            and before_context.endswith(("残りは", "残りが", "残量は", "残量が"))
            and after_context.startswith(
                ("になる", "になっ", "になり", "になれ", "になろ")
            )
        )
        if (
            not remaining_fraction
            and 1 <= left_num <= 12
            and 1 <= right_num <= 31
            and _DATE_SUFFIX_PATTERN.match(after_context)
        ):
            adjustments.append(
                AppliedAdjustment(
                    source="normalization",
                    rule_id="date_slash",
                    original_start=abs_start,
                    original_end=abs_end,
                    original_surface=match.group(0),
                    replacement=f"{left_num}月{right_num}日",
                )
            )
        elif right_num >= 2 and (
            remaining_fraction
            or _FRACTION_PREFIX_PATTERN.search(before_context)
            or _FRACTION_SUFFIX_PATTERN.match(after_context)
        ):
            adjustments.append(
                AppliedAdjustment(
                    source="normalization",
                    rule_id="fraction_slash",
                    original_start=abs_start,
                    original_end=abs_end,
                    original_surface=match.group(0),
                    replacement=f"{right_num}分の{left_num}",
                )
            )
    return adjustments


def _find_normalization_matches_on_span(
    full_text: str,
    span_start: int,
    span_end: int,
) -> list[AppliedAdjustment]:
    """辞書で保護されていない原文区間に対して数値・記号調整規則を適用する。"""
    segment = full_text[span_start:span_end]
    candidates: list[AppliedAdjustment] = []

    for match in _TEMP_UNIT_PATTERN.finditer(segment):
        abs_start = span_start + match.start()
        abs_end = span_start + match.end()
        candidates.append(
            AppliedAdjustment(
                source="normalization",
                rule_id="temperature_unit",
                original_start=abs_start,
                original_end=abs_end,
                original_surface=match.group(0),
                replacement="℃",
            )
        )

    for match in _NEGATIVE_NUMBER_PATTERN.finditer(segment):
        abs_start = span_start + match.start()
        abs_end = span_start + match.end()
        # 区間先頭が辞書置換直後など英数字直後の場合は負号扱いにしない。
        if abs_start > 0 and _is_ascii_word_char(
            unicodedata.normalize("NFKC", full_text[abs_start - 1])
        ):
            continue
        candidates.append(
            AppliedAdjustment(
                source="normalization",
                rule_id="negative_number",
                original_start=abs_start,
                original_end=abs_end,
                original_surface=match.group(0),
                replacement="マイナス",
            )
        )

    candidates.extend(_apply_slash_rules_on_span(full_text, span_start, span_end))
    candidates.sort(key=lambda item: (item.original_start, -item.original_end))

    # 重なりがない候補だけを採用する。
    accepted: list[AppliedAdjustment] = []
    last_end = span_start
    for item in candidates:
        if item.original_start < last_end:
            continue
        accepted.append(item)
        last_end = item.original_end
    return accepted


def prepare_reading_text(
    text: str,
    *,
    dictionary: ReadingDictionary | None = None,
    enable_normalization_rules: bool = True,
) -> ReadingPreparationResult:
    """原文を保持したまま、辞書優先置換と数値・記号調整を適用した読み上げ用文字列を作る。"""
    dict_adjustments = (
        _find_dictionary_matches(text, dictionary) if dictionary is not None else []
    )

    all_adjustments: list[AppliedAdjustment] = list(dict_adjustments)
    if enable_normalization_rules:
        cursor = 0
        for item in dict_adjustments:
            if cursor < item.original_start:
                all_adjustments.extend(
                    _find_normalization_matches_on_span(
                        text, cursor, item.original_start
                    )
                )
            cursor = item.original_end
        if cursor < len(text):
            all_adjustments.extend(
                _find_normalization_matches_on_span(text, cursor, len(text))
            )

    all_adjustments.sort(key=lambda item: item.original_start)
    if not all_adjustments:
        return ReadingPreparationResult(
            original_text=text,
            reading_text=text,
            adjustments=(),
            rules_enabled=enable_normalization_rules,
        )

    chunks: list[str] = []
    cursor = 0
    for item in all_adjustments:
        if cursor < item.original_start:
            chunks.append(text[cursor : item.original_start])
        chunks.append(item.replacement)
        cursor = item.original_end
    if cursor < len(text):
        chunks.append(text[cursor:])

    return ReadingPreparationResult(
        original_text=text,
        reading_text="".join(chunks),
        adjustments=tuple(all_adjustments),
        rules_enabled=enable_normalization_rules,
    )
