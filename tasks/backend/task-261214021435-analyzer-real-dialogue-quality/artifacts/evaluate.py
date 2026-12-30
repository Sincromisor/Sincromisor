"""合成原本の完全性を検証し、読み・影響区分・方式間の差分を公開集計する。"""

import hashlib
import itertools
import logging
import unicodedata
from pathlib import Path
from typing import Literal

from experiment import (
    ARTIFACTS,
    CASES,
    CONTROL,
    MODES,
    OUT,
    PAUSE,
    RATE,
    SEVERITIES,
    Case,
    Condition,
    Manifest,
    Record,
    Severity,
    load_cases,
    pcm,
    sha256,
    stem,
    validate_manifest,
    validate_origin,
    write_model,
)
from japanese_analyzer.analyzer import AnalyzerStatus
from japanese_analyzer.voicevox_mora import VOICEVOX_MORA_PHONEMES, hiragana_to_katakana
from pydantic import BaseModel, Field
from sincro_models import VoiceVoxQuery

LOGGER = logging.getLogger(__name__)
SUMMARY = ARTIFACTS / "summary.json"
REPORT = ARTIFACTS / "summary.md"
LONG_VOWELS = dict(zip("aiueo", "あいうえお", strict=True))


def normalize_reading(text: str) -> str:
    """カナをひらがなに揃え、直前のモーラに応じて長音を同じ母音に揃える。

    お段＋うとえ段＋いは長音表記として扱う。音の脱落や子音差は残す。
    助詞だけの揺れはCSVの許容読みで扱い、語内の仮名の区別を維持する。
    """
    kana = hiragana_to_katakana(unicodedata.normalize("NFKC", text))
    result: list[str] = []
    previous_vowel = ""
    index = 0
    while index < len(kana):
        char = kana[index]
        if char.isspace() or unicodedata.category(char).startswith("P"):
            index += 1
            continue
        if char == "ー" and previous_vowel in LONG_VOWELS:
            result.append(LONG_VOWELS[previous_vowel])
            index += 1
            continue
        # 拗音・外来語の2文字モーラを優先して母音を得る。
        mora = kana[index : index + 2]
        if mora not in VOICEVOX_MORA_PHONEMES:
            mora = char
        phonemes = VOICEVOX_MORA_PHONEMES.get(mora)
        if mora == "ウ" and previous_vowel == "o":
            result.append("お")
        elif mora == "イ" and previous_vowel == "e":
            result.append("え")
        else:
            result.append(
                "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in mora)
            )
        previous_vowel = phonemes[1] if phonemes is not None else ""
        # 連続した長音の表記にも同じ母音を使う。
        if mora == "ウ" and result[-1] == "お":
            previous_vowel = "o"
        elif mora == "イ" and result[-1] == "え":
            previous_vowel = "e"
        index += len(mora)
    return "".join(result)


def extract_reading(query: VoiceVoxQuery) -> str:
    """アクセント句のモーラ表記を連結する。休止と無声化は聴取で評価する。"""
    return normalize_reading(
        "".join(mora.text for phrase in query.accent_phrases for mora in phrase.moras)
    )


class Result(BaseModel):
    """公開可能な1条件・1文の照合結果。代替と対照の一致判定はNoneとする。"""

    number: str
    style: int
    condition: Condition
    severity: Severity
    reading: str
    matched: bool | None
    fallback: bool
    sha256: str


class SeverityCount(BaseModel):
    """評価文のある影響区分内の一致・不一致・代替除外数。"""

    matched: int = 0
    mismatched: int = 0
    excluded_fallback: int = 0
    examples: list[str] = Field(default_factory=list)


class ConditionCount(BaseModel):
    """スタイルごとの条件別集計。代表誤読は番号・期待読み・実読みを含む。"""

    style: int
    condition: Condition
    severity: dict[Severity, SeverityCount]
    fallback_cases: list[str]
    http_success: int
    synthesis_success: int


type Transition = Literal[
    "improved", "worsened", "unchanged_match", "unchanged_mismatch", "excluded_fallback"
]


class Difference(BaseModel):
    """同じスタイルにおける2条件の評価文64件の差分。"""

    style: int
    before: Condition
    after: Condition
    transitions: dict[Transition, list[str]]
    wav_equal: int
    wav_different: int
    control_wav_equal: bool


class Summary(BaseModel):
    """集計結果と再現に必要な入力・原本の識別情報。"""

    manifest: Manifest
    results: list[Result]
    counts: list[ConditionCount]
    differences: list[Difference]
    ordered_wav_sha256: dict[str, str]


def _check_record(
    folder: Path, manifest: Manifest, case: Case, style: int, condition: Condition
) -> Result:
    base = stem(folder, style, case.number, condition)
    record = Record.model_validate_json(base.with_suffix(".json").read_bytes())
    if (record.number, record.style, record.condition) != (
        case.number,
        style,
        condition,
    ):
        raise ValueError(f"Record identity mismatch: {base.name}")
    fallback = validate_origin(record, manifest)
    if (
        VoiceVoxQuery.model_validate_json(base.with_suffix(".raw.json").read_bytes())
        != record.raw
    ):
        raise ValueError(f"Raw query mismatch: {base.name}")
    if (
        condition != "direct"
        and AnalyzerStatus.model_validate_json(
            base.with_suffix(".status.json").read_bytes()
        )
        != record.status
    ):
        raise ValueError(f"Status JSON mismatch: {base.name}")
    expected_query = record.raw.model_copy(deep=True)
    expected_query.prePhonemeLength = expected_query.postPhonemeLength = PAUSE
    expected_query.outputSamplingRate = RATE
    expected_query.outputStereo = False
    for phrase in expected_query.accent_phrases:
        if phrase.pause_mora is not None:
            phrase.pause_mora.vowel_length = PAUSE
    if record.query != expected_query:
        raise ValueError(f"Conversation adjustment mismatch: {base.name}")
    wav_path = base.with_suffix(".wav")
    if sha256(wav_path) != record.sha256 or len(pcm(wav_path)) != record.frames * 2:
        raise ValueError(f"WAV integrity failure: {base.name}")
    reading = extract_reading(record.query)
    matched = (
        None
        if case.number == CONTROL or fallback
        else reading
        in {normalize_reading(variant) for variant in [case.expected, *case.allowed]}
    )
    return Result(
        number=case.number,
        style=style,
        condition=condition,
        severity=case.severity,
        reading=reading,
        matched=matched,
        fallback=fallback,
        sha256=record.sha256,
    )


def _count(
    cases: list[Case], results: list[Result], style: int, condition: Condition
) -> ConditionCount:
    counts = {severity: SeverityCount() for severity in SEVERITIES}
    for case, result in zip(cases, results, strict=True):
        if case.number == CONTROL:
            continue
        count = counts[case.severity]
        if result.matched is True:
            count.matched += 1
        elif result.matched is False:
            count.mismatched += 1
            if len(count.examples) < 3:
                count.examples.append(
                    f"{case.number} {case.text}：{case.expected} → {result.reading or '（無発音）'}"
                )
        else:
            count.excluded_fallback += 1
    return ConditionCount(
        style=style,
        condition=condition,
        severity=counts,
        fallback_cases=[r.number for r in results if r.fallback],
        http_success=len(results),
        synthesis_success=len(results),
    )


def transition(before: Result, after: Result) -> Transition:
    """一致判定の遷移を分類する。代替を含む組は両方式の比較から除外する。"""
    if before.matched is None or after.matched is None:
        return "excluded_fallback"
    if before.matched == after.matched:
        return "unchanged_match" if before.matched else "unchanged_mismatch"
    return "improved" if after.matched else "worsened"


def _difference(
    style: int,
    before: Condition,
    after: Condition,
    left: list[Result],
    right: list[Result],
) -> Difference:
    transitions: dict[Transition, list[str]] = {
        "improved": [],
        "worsened": [],
        "unchanged_match": [],
        "unchanged_mismatch": [],
        "excluded_fallback": [],
    }
    equal = 0
    for a, b in zip(left[:-1], right[:-1], strict=True):
        transitions[transition(a, b)].append(a.number)
        equal += a.sha256 == b.sha256
    return Difference(
        style=style,
        before=before,
        after=after,
        transitions=transitions,
        wav_equal=equal,
        wav_different=len(left) - 1 - equal,
        control_wav_equal=left[-1].sha256 == right[-1].sha256,
    )


def collect(folder: Path = OUT) -> Summary:
    """全原本が揃い整合する場合だけ公開集計を返す。実サービスへの接続は不要。"""
    manifest = Manifest.model_validate_json((folder / "manifest.json").read_bytes())
    if (
        Manifest.model_validate_json((folder / "complete.json").read_bytes())
        != manifest
    ):
        raise ValueError("Comparison not completed or manifest mismatch")
    validate_manifest(manifest)
    validate_manifest(manifest, folder / "cases.csv")
    cases = load_cases(CASES)
    results: list[Result] = []
    counts: list[ConditionCount] = []
    differences: list[Difference] = []
    hashes: dict[str, str] = {}
    for style in manifest.styles:
        by_condition: dict[Condition, list[Result]] = {}
        for condition in MODES:
            group = [
                _check_record(folder, manifest, case, style.id, condition)
                for case in cases
            ]
            by_condition[condition] = group
            results.extend(group)
            counts.append(_count(cases, group, style.id, condition))
            hashes[f"{style.id}-{condition}"] = hashlib.sha256(
                b"".join(bytes.fromhex(r.sha256) for r in group)
            ).hexdigest()
        for before, after in itertools.combinations(MODES, 2):
            differences.append(
                _difference(
                    style.id, before, after, by_condition[before], by_condition[after]
                )
            )
    return Summary(
        manifest=manifest,
        results=results,
        counts=counts,
        differences=differences,
        ordered_wav_sha256=hashes,
    )


def markdown(summary: Summary) -> str:
    """影響区分別の件数と全10組の方式間差分を日本語の表へまとめる。"""
    lines = [
        "# 読みと音声の機械比較",
        "",
        "各区分は一致 / 不一致 / 代替除外の件数。65番は代替対照として別扱いとする。",
        "C区分も読みの照合結果であり、自然さ・無声化・アクセントの優劣は聴取で判定する。",
        "",
    ]
    cases = {case.number: case for case in load_cases()}
    for style in summary.manifest.styles:
        lines += [
            f"## スタイル {style.id}（{style.speaker}・{style.name}）",
            "",
            "| 条件 | A | B | C |",
            "| --- | --- | --- | --- |",
        ]
        for count in summary.counts:
            if count.style == style.id:
                cells = [
                    f"{count.severity[s].matched} / {count.severity[s].mismatched} / {count.severity[s].excluded_fallback}"
                    for s in SEVERITIES
                ]
                lines.append(f"| {count.condition} | {' | '.join(cells)} |")
        lines += ["", "### 代表誤読・代替", ""]
        for count in summary.counts:
            if count.style != style.id:
                continue
            lines.append(
                f"- {count.condition}（HTTP・合成成功 各{count.http_success}件、代替 {len(count.fallback_cases)}件、番号 {', '.join(count.fallback_cases) or 'なし'}）"
            )
            for severity, item in count.severity.items():
                lines.extend(f"    - {severity} {example}" for example in item.examples)
        lines += [
            "",
            "### 方式間の差分",
            "",
            "| 比較 | 改善 / 悪化 | 不変一致 / 不変不一致 / 代替除外 | WAV同一 / 差分 |",
            "| --- | --- | --- | --- |",
        ]
        for diff in summary.differences:
            if diff.style != style.id:
                continue
            t = diff.transitions
            lines.append(
                f"| {diff.before} → {diff.after} | {len(t['improved'])} / {len(t['worsened'])} | {len(t['unchanged_match'])} / {len(t['unchanged_mismatch'])} / {len(t['excluded_fallback'])} | {diff.wav_equal} / {diff.wav_different} |"
            )
        for diff in summary.differences:
            if diff.style != style.id or (diff.before, diff.after) not in {
                ("standard-adjusted", "mecari-adjusted"),
                ("direct", "standard-adjusted"),
            }:
                continue
            lines += ["", f"#### {diff.before} → {diff.after}", ""]
            for key, label in (
                ("improved", "改善"),
                ("worsened", "悪化"),
                ("unchanged_match", "不変一致"),
                ("unchanged_mismatch", "不変不一致"),
                ("excluded_fallback", "代替除外"),
            ):
                numbers = diff.transitions[key]
                lines.append(f"- {label} {len(numbers)}件")
                if key in ("improved", "worsened"):
                    for num in numbers:
                        a = next(
                            r
                            for r in summary.results
                            if (r.style, r.number, r.condition)
                            == (style.id, num, diff.before)
                        )
                        b = next(
                            r
                            for r in summary.results
                            if (r.style, r.number, r.condition)
                            == (style.id, num, diff.after)
                        )
                        lines.append(
                            f"    - {num}（{cases[num].severity}）{cases[num].text}：{a.reading} → {b.reading}"
                        )
                elif numbers:
                    lines.append(f"    - {', '.join(numbers)}")
        lines.append("")
    lines += [
        "## 使用版と原本の識別",
        "",
        f"- VOICEVOX版 {summary.manifest.engine_version} / {summary.manifest.engine_manifest_version}",
        f"- コア版 {', '.join(summary.manifest.core_versions)}",
        "- 入力・原本のSHA-256、各文の適用規則、全件の読みと差分内訳は [summary.json](summary.json) に記録した。",
        "",
    ]
    return "\n".join(lines)


def main() -> None:
    """原本を検証し、公開可能な要約を書き出す。"""
    summary = collect()
    write_model(SUMMARY, summary)
    REPORT.write_text(markdown(summary), encoding="utf-8")
    LOGGER.info("Validated records: %d", len(summary.results))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
