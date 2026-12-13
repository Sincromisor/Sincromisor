"""Mecariの発音・アクセント予測をVOICEVOXのAquesTalk風記法とVoiceVoxQueryへ変換する。

本モジュールは純粋計算のみを担い、HTTP通信やワーカー制御を持たない。
変換できない入力（発音モーラ不在、未知発音、アクセント欠落、非対応モーラ等）は
本文を含まない `MecariConversionError` として返し、上位層で標準解析へ代替させる。
"""

from dataclasses import dataclass

from sincro_models.VoiceVoxQuery import VoiceVoxAccentPhrase, VoiceVoxQuery

from .mecari.models import MecariAnalysisResult, MecariPronPart, MecariToken
from .voicevox_mora import (
    DEVOICE_TARGET_VOWELS,
    VOICELESS_CONSONANTS,
    VOICEVOX_MORA_FALLBACK,
    VOICEVOX_MORA_PHONEMES,
    VOWEL_TO_LONG_KANA,
    hiragana_to_katakana,
)

# クエリ変換・無声化・記法生成ロジックの版識別子。仕様変更時はこの値を上げる。
MECARI_QUERY_CONVERTER_VERSION = "q2"
# VOICEVOX parse_kanaの1句あたりループ上限(300)に対し、安全余裕を持たせたモーラ上限。
MAX_MORAS_PER_PHRASE = 250

# 標準VOICEVOX /audio_query と同じ既定値群。
DEFAULT_SPEED_SCALE = 1.0
DEFAULT_PITCH_SCALE = 0.0
DEFAULT_INTONATION_SCALE = 1.0
DEFAULT_VOLUME_SCALE = 1.0
DEFAULT_PRE_PHONEME_LENGTH = 0.1
DEFAULT_POST_PHONEME_LENGTH = 0.1
DEFAULT_PAUSE_LENGTH_SCALE = 1.0

_DEVOICED_VOWELS = frozenset({"A", "I", "U", "E", "O"})
_FRICATIVE_CONSONANTS = frozenset({"s", "sh", "h", "hy", "f"})
_QUESTION_MARKS = ("?", "？")
# 短い括弧境界の直後は、独立した句と予測されやすい付属語を前句へ戻す。
_SHORT_BOUNDARY_SUFFIXES = frozenset(
    {"です", "ます", "でし", "まし", "に", "は", "が", "を", "の", "と", "も"}
)
_PAUSE_SILENCE_LEVELS = frozenset({"medium", "long", "generic"})


class MecariConversionError(Exception):
    """Mecari出力をVOICEVOXのAquesTalk風記法へ安全に変換できない場合の例外。

    運用ログ・エラー応答の秘匿方針に従い、例外メッセージへ本文やカナを含めない。
    """

    def __init__(self, reason: str) -> None:
        self.reason = reason
        super().__init__(f"Mecari conversion failed ({reason})")


@dataclass(frozen=True, slots=True)
class ConvertedPhrase:
    """AquesTalk風記法へ整形する直前の1アクセント句。

    `accent` は1始まりの下げ核位置であり、平板型（`is_flat=True`）はVOICEVOXの
    AquesTalk風記法規則に従って `len(moras)` へ写像される。
    """

    moras: tuple[str, ...]
    accent: int
    is_flat: bool
    devoiced_indices: tuple[int, ...]
    pause_after: bool
    is_interrogative: bool


@dataclass(frozen=True, slots=True)
class ConvertedKanaPlan:
    """変換済みアクセント句列とVOICEVOX `/accent_phrases?is_kana=true` 用文字列。"""

    phrases: tuple[ConvertedPhrase, ...]
    kana: str


@dataclass
class _PhraseBuilder:
    """解析トークン列から1アクセント句を段階的に組み立てる内部作業状態。"""

    moras: list[str]
    from_long_vowel: list[bool]
    nucleus: int | None = None
    pause_after: bool = False
    is_interrogative: bool = False


def _token_has_question_mark(token: MecariToken) -> bool:
    """原文または正規化後表記に疑問符が含まれるか判定する。"""
    return any(
        mark in token.surface or mark in token.normalized_surface
        for mark in _QUESTION_MARKS
    )


def _convert_part_moras(
    part: MecariPronPart,
    builder: _PhraseBuilder,
) -> None:
    """1発音部分のひらがなモーラ列をVOICEVOX受理可能なカタカナモーラ列へ展開する。"""
    for raw_mora in part.moras:
        kata = hiragana_to_katakana(raw_mora)
        if kata == "ー":
            if not builder.moras:
                raise MecariConversionError("invalid_long_vowel")
            prev_phonemes = VOICEVOX_MORA_PHONEMES.get(builder.moras[-1])
            if prev_phonemes is None:
                raise MecariConversionError("invalid_long_vowel")
            expanded = VOWEL_TO_LONG_KANA.get(prev_phonemes[1])
            if expanded is None:
                raise MecariConversionError("invalid_long_vowel")
            builder.moras.append(expanded)
            builder.from_long_vowel.append(True)
        else:
            kata = VOICEVOX_MORA_FALLBACK.get(kata, kata)
            if kata not in VOICEVOX_MORA_PHONEMES:
                raise MecariConversionError("unsupported_mora")
            builder.moras.append(kata)
            builder.from_long_vowel.append(False)

        if len(builder.moras) > MAX_MORAS_PER_PHRASE:
            raise MecariConversionError("phrase_too_long")


def _select_devoiced_indices(
    moras: list[str],
    from_long_vowel: list[bool],
    *,
    accent: int,
    is_interrogative: bool,
) -> tuple[int, ...]:
    """東京方言の保守的な規則に従い、無声化するモーラの0始まり位置を返す。

    連続無声化、長音直前、核位置、および疑問文末モーラの無声化は避ける。
    特に疑問文末モーラを無声化するとpitchが0となり、VOICEVOX側の疑問文語尾上昇
    （upspeak）が発動しなくなるため必ず有声のまま残す。
    """
    devoiced: list[int] = []
    count = len(moras)
    for idx, mora in enumerate(moras):
        if devoiced and devoiced[-1] == idx - 1:
            continue
        # 平板型の末尾にも記法上のアクセント印が付くため、変換後の位置で判定する。
        if idx + 1 == accent:
            continue
        # 長音展開された母音が直後に続く場合は長母音のため無声化しない。
        if idx + 1 < count and from_long_vowel[idx + 1]:
            continue

        consonant, vowel = VOICEVOX_MORA_PHONEMES[mora]
        if consonant not in VOICELESS_CONSONANTS or vowel not in DEVOICE_TARGET_VOWELS:
            continue

        # 「でした」「ました」のシは通常の無声子音間の規則で扱える。
        # 「ですね」「ますね」では、次が有声子音でもスを無声化する。
        polite_ending = (idx == count - 1 and not is_interrogative) or (
            idx == count - 2 and moras[-1] == "ネ"
        )
        if (
            polite_ending
            and idx > 0
            and mora == "ス"
            and moras[idx - 1] in ("デ", "マ")
        ):
            devoiced.append(idx)
            continue

        if idx + 1 < count:
            next_consonant, _next_vowel = VOICEVOX_MORA_PHONEMES[moras[idx + 1]]
            # 摩擦音どうしの連続（例: マイナスサンドの「スサ」、ススムの「スス」）は
            # 無声化で促音様に潰れやすいため有声のまま保つ。
            if next_consonant in VOICELESS_CONSONANTS and not (
                consonant in _FRICATIVE_CONSONANTS
                and next_consonant in _FRICATIVE_CONSONANTS
            ):
                devoiced.append(idx)
    return tuple(devoiced)


def _finalize_phrase(builder: _PhraseBuilder) -> ConvertedPhrase:
    """作業中のアクセント句を検証し、AquesTalk風記法用の不変表現へ確定する。"""
    count = len(builder.moras)
    if builder.nucleus is None:
        # VOICEVOXのAquesTalk風記法は1句につき必ず1つのアクセント位置(1..N)を要求し、
        # 平板型と句末の尾高型はいずれも末尾位置(accent=N)で表現される。
        is_flat = True
        accent = count
    else:
        is_flat = False
        accent = min(max(builder.nucleus, 1), count)

    devoiced = _select_devoiced_indices(
        builder.moras,
        builder.from_long_vowel,
        accent=accent,
        is_interrogative=builder.is_interrogative,
    )
    return ConvertedPhrase(
        moras=tuple(builder.moras),
        accent=accent,
        is_flat=is_flat,
        devoiced_indices=devoiced,
        pause_after=builder.pause_after,
        is_interrogative=builder.is_interrogative,
    )


def _format_converted_phrases(phrases: list[ConvertedPhrase]) -> str:
    """ConvertedPhrase列をVOICEVOX /accent_phrases?is_kana=true 向けの文字列へ整形する。"""
    formatted: list[str] = []
    for idx, phrase in enumerate(phrases):
        devoiced_set = set(phrase.devoiced_indices)
        buf: list[str] = []
        for mora_idx, mora in enumerate(phrase.moras):
            if mora_idx in devoiced_set:
                buf.append("_")
            buf.append(mora)
            if mora_idx + 1 == phrase.accent:
                buf.append("'")
        if phrase.is_interrogative:
            buf.append("？")
        if idx < len(phrases) - 1:
            buf.append("、" if phrase.pause_after else "/")
        formatted.append("".join(buf))
    return "".join(formatted)


def convert_mecari_to_kana(result: MecariAnalysisResult) -> ConvertedKanaPlan:
    """Mecari解析結果をモーラ単位でアクセント句へ組み立て、AquesTalk風記法へ変換する。

    Raises:
        MecariConversionError: 発音モーラ不在、未知発音、アクセント欠落、非対応モーラ等の場合。
    """
    builders: list[_PhraseBuilder] = []
    current: _PhraseBuilder | None = None
    after_short = False

    for token in result.tokens:
        has_question = _token_has_question_mark(token)
        for part in token.pron_parts:
            if part.kind == "unknown":
                raise MecariConversionError("unknown_pronunciation")

            if part.kind == "empty":
                if has_question and builders:
                    builders[-1].is_interrogative = True
                continue

            if part.kind == "silence":
                if builders:
                    if has_question:
                        builders[-1].is_interrogative = True
                    if part.silence_level in _PAUSE_SILENCE_LEVELS:
                        builders[-1].pause_after = True
                # 実際の休止は次の句開始予測に関係なく分断する。短い境界だけは
                # 次の発音を見て、括弧の後の付属語を前句に含めるか決める。
                after_short = part.silence_level == "short"
                if not after_short or has_question:
                    current = None
                continue

            if not part.moras:
                continue
            if not part.has_accent:
                raise MecariConversionError("missing_accent")

            attach = (
                after_short and token.normalized_surface in _SHORT_BOUNDARY_SUFFIXES
            )
            after_short = False
            if current is None or (part.phrase_start and not attach):
                current = _PhraseBuilder(moras=[], from_long_vowel=[])
                builders.append(current)

            offset = len(current.moras)
            _convert_part_moras(part, current)
            if part.accent_type > 0 and current.nucleus is None:
                current.nucleus = offset + part.accent_type

    if not builders:
        raise MecariConversionError("no_speech_moras")

    # 末尾句の休止はAquesTalk風記法では末尾「、」が構文エラーになるため落とす。
    builders[-1].pause_after = False
    phrases = [_finalize_phrase(builder) for builder in builders]
    return ConvertedKanaPlan(
        phrases=tuple(phrases),
        kana=_format_converted_phrases(phrases),
    )


def format_voicevox_kana(accent_phrases: list[VoiceVoxAccentPhrase]) -> str:
    """VOICEVOXのAccentPhrase列から標準/audio_queryと同一規則でkana文字列を組み立てる。"""
    parts: list[str] = []
    for idx, phrase in enumerate(accent_phrases):
        buf: list[str] = []
        for mora_idx, mora in enumerate(phrase.moras):
            if mora.vowel in _DEVOICED_VOWELS:
                buf.append("_")
            buf.append(mora.text)
            if mora_idx + 1 == phrase.accent:
                buf.append("'")
        if phrase.is_interrogative:
            buf.append("？")
        if idx < len(accent_phrases) - 1:
            buf.append("、" if phrase.pause_mora is not None else "/")
        parts.append("".join(buf))
    return "".join(parts)


def build_voicevox_query(
    accent_phrases: list[VoiceVoxAccentPhrase],
    *,
    output_sampling_rate: int,
) -> VoiceVoxQuery:
    """取得済みアクセント句と話者・エンジンの既定標本化周波数から完全なVoiceVoxQueryを作る。"""
    return VoiceVoxQuery(
        accent_phrases=accent_phrases,
        speedScale=DEFAULT_SPEED_SCALE,
        pitchScale=DEFAULT_PITCH_SCALE,
        intonationScale=DEFAULT_INTONATION_SCALE,
        volumeScale=DEFAULT_VOLUME_SCALE,
        prePhonemeLength=DEFAULT_PRE_PHONEME_LENGTH,
        postPhonemeLength=DEFAULT_POST_PHONEME_LENGTH,
        pauseLength=None,
        pauseLengthScale=DEFAULT_PAUSE_LENGTH_SCALE,
        outputSamplingRate=output_sampling_rate,
        outputStereo=False,
        kana=format_voicevox_kana(accent_phrases),
    )
