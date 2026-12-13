"""Mecari解析結果からAquesTalk風記法・VoiceVoxQueryへの純粋変換を検証する。"""

import pytest
from japanese_analyzer.kana_converter import (
    MAX_MORAS_PER_PHRASE,
    MecariConversionError,
    build_voicevox_query,
    convert_mecari_to_kana,
    format_voicevox_kana,
)
from japanese_analyzer.mecari.models import (
    MecariAnalysisResult,
    MecariPronPart,
    MecariToken,
)
from sincro_models.VoiceVoxQuery import VoiceVoxAccentPhrase, VoiceVoxMora


def _part(
    moras: list[str],
    *,
    kind: str = "speech",
    silence_level: str | None = None,
    has_accent: bool = True,
    phrase_start: bool = False,
    accent_type: int = 0,
) -> MecariPronPart:
    return MecariPronPart(
        pronunciation="".join(moras) if kind == "speech" else (silence_level or ""),
        moras=moras,
        kind=kind,  # type: ignore[arg-type]  # reason: テスト補助関数で文字列リテラルを渡す。
        silence_level=silence_level,  # type: ignore[arg-type]  # reason: テスト補助関数で文字列リテラルを渡す。
        has_accent=has_accent,
        phrase_start=phrase_start,
        accent_type=accent_type,
        is_foreign_script=False,
    )


def _token(surface: str, parts: list[MecariPronPart]) -> MecariToken:
    return MecariToken(
        leading_whitespace="",
        surface=surface,
        normalized_surface=surface,
        orig_byte_begin=0,
        orig_byte_end=len(surface.encode("utf-8")),
        norm_byte_begin=0,
        norm_byte_end=len(surface.encode("utf-8")),
        is_semiotic=False,
        pron_parts=parts,
    )


def _result(text: str, tokens: list[MecariToken]) -> MecariAnalysisResult:
    return MecariAnalysisResult(
        input_text=text,
        normalized_text=text,
        trailing_whitespace="",
        tokens=tokens,
        model_version="models-20261212",
    )


def test_convert_tokyo_question_with_flat_long_vowel_devoicing_and_interrogative():
    mecari = _result(
        "東京へ行きますか？",
        [
            _token(
                "東京",
                [_part(["と", "ー", "きょ", "ー"], phrase_start=True, accent_type=0)],
            ),
            _token("へ", [_part(["え"], phrase_start=False, accent_type=0)]),
            _token("行き", [_part(["い", "き"], phrase_start=True, accent_type=0)]),
            _token("ます", [_part(["ま", "す"], phrase_start=False, accent_type=1)]),
            _token("か", [_part(["か"], phrase_start=False, accent_type=0)]),
            _token(
                "？",
                [_part([], kind="silence", silence_level="medium", has_accent=False)],
            ),
        ],
    )

    plan = convert_mecari_to_kana(mecari)
    assert plan.kana == "トオキョオエ'/イキマ'_スカ？"
    assert len(plan.phrases) == 2
    assert plan.phrases[0].is_flat is True
    assert plan.phrases[0].accent == 5
    assert plan.phrases[1].is_flat is False
    assert plan.phrases[1].accent == 3
    assert plan.phrases[1].devoiced_indices == (3,)
    assert plan.phrases[1].is_interrogative is True
    assert plan.phrases[1].pause_after is False


def test_flat_vs_odaka_with_particle_and_standalone_mapping():
    # 助詞付きでは尾高型(ハシ'ト)と平板型(ハ_シト')が明確に分かれる。
    with_particle = _result(
        "橋と端",
        [
            _token("橋", [_part(["は", "し"], phrase_start=True, accent_type=2)]),
            _token("と", [_part(["と"], phrase_start=False, accent_type=0)]),
            _token("端", [_part(["は", "し"], phrase_start=True, accent_type=0)]),
            _token("と", [_part(["と"], phrase_start=False, accent_type=0)]),
        ],
    )
    plan_particle = convert_mecari_to_kana(with_particle)
    assert plan_particle.kana == "ハシ'ト/ハ_シト'"
    assert plan_particle.phrases[0].is_flat is False
    assert plan_particle.phrases[0].accent == 2
    assert plan_particle.phrases[1].is_flat is True
    assert plan_particle.phrases[1].accent == 3

    # 助詞なし句末では平板型・尾高型ともに AquesTalk風記法の末尾アクセント(ハシ')へ写像される。
    standalone_flat = convert_mecari_to_kana(
        _result(
            "端",
            [_token("端", [_part(["は", "し"], phrase_start=True, accent_type=0)])],
        )
    )
    standalone_odaka = convert_mecari_to_kana(
        _result(
            "橋",
            [_token("橋", [_part(["は", "し"], phrase_start=True, accent_type=2)])],
        )
    )
    assert standalone_flat.kana == "ハシ'"
    assert standalone_odaka.kana == "ハシ'"
    assert standalone_flat.phrases[0].is_flat is True
    assert standalone_odaka.phrases[0].is_flat is False


def test_devoicing_rules_and_interrogative_upspeak_guard():
    # 連続無声化回避(ウ_ツクシ'イ)、無声子音間(_キタカゼ')、句末デス(シュウゴオデ'_ス)。
    mecari = _result(
        "美しい北風、集合です。",
        [
            _token(
                "美しい",
                [
                    _part(
                        ["う", "つ", "く", "し", "い"], phrase_start=True, accent_type=4
                    )
                ],
            ),
            _token(
                "北風",
                [_part(["き", "た", "か", "ぜ"], phrase_start=True, accent_type=0)],
            ),
            _token(
                "、",
                [_part([], kind="silence", silence_level="medium", has_accent=False)],
            ),
            _token(
                "集合",
                [_part(["しゅ", "ー", "ご", "ー"], phrase_start=True, accent_type=0)],
            ),
            _token("です", [_part(["で", "す"], phrase_start=False, accent_type=1)]),
            _token(
                "。",
                [_part([], kind="silence", silence_level="medium", has_accent=False)],
            ),
        ],
    )
    assert (
        convert_mecari_to_kana(mecari).kana
        == "ウ_ツクシ'イ/_キタカゼ'、シュウゴオデ'_ス"
    )

    # 疑問文末の「です？」はVOICEVOXのupspeakを壊さないよう末尾「ス」を無声化しない。
    interrogative_desu = _result(
        "本当です？",
        [
            _token(
                "本当",
                [_part(["ほ", "ん", "と", "ー"], phrase_start=True, accent_type=0)],
            ),
            _token("です", [_part(["で", "す"], phrase_start=False, accent_type=1)]),
            _token(
                "？",
                [_part([], kind="silence", silence_level="medium", has_accent=False)],
            ),
        ],
    )
    assert convert_mecari_to_kana(interrogative_desu).kana == "ホントオデ'ス？"

    # 摩擦音どうしの連続（ス+サ、ス+ス）は促音様の潰れを防ぐため無声化しない。
    fricative_seq = _result(
        "マイナス三度",
        [
            _token(
                "マイナス",
                [_part(["ま", "い", "な", "す"], phrase_start=True, accent_type=0)],
            ),
            _token("3", [_part(["さ", "ん"], phrase_start=False, accent_type=1)]),
            _token("度", [_part(["ど"], phrase_start=False, accent_type=0)]),
        ],
    )
    assert convert_mecari_to_kana(fricative_seq).kana == "マイナスサ'ンド"


def test_yoon_foreign_moras_short_silence_and_empty_question_mark():
    # 外来語モーラとフュ->ヒュ写像、short休止(/)、疑問符+感嘆符の連続。
    mecari = _result(
        "（フュージョン）クォーツ？！",
        [
            _token(
                "（",
                [_part([], kind="silence", silence_level="short", has_accent=False)],
            ),
            _token(
                "フュージョン",
                [_part(["ふゅ", "ー", "じょ", "ん"], phrase_start=True, accent_type=1)],
            ),
            _token(
                "）",
                [_part([], kind="silence", silence_level="short", has_accent=False)],
            ),
            _token(
                "クォーツ",
                [_part(["くぉ", "ー", "つ"], phrase_start=True, accent_type=1)],
            ),
            _token(
                "？",
                [_part([], kind="silence", silence_level="medium", has_accent=False)],
            ),
            _token("！", [_part([], kind="empty", has_accent=False)]),
        ],
    )
    assert convert_mecari_to_kana(mecari).kana == "ヒュ'ウジョン/クォ'オツ？"


@pytest.mark.parametrize(
    ("tokens", "expected_reason"),
    [
        (
            [
                _token(
                    "？",
                    [
                        _part(
                            [], kind="silence", silence_level="medium", has_accent=False
                        )
                    ],
                )
            ],
            "no_speech_moras",
        ),
        (
            [_token("★", [_part([], kind="unknown", has_accent=False)])],
            "unknown_pronunciation",
        ),
        (
            [
                _token(
                    "東京", [_part(["と", "きょ"], phrase_start=True, has_accent=False)]
                )
            ],
            "missing_accent",
        ),
        (
            [_token("ー", [_part(["ー"], phrase_start=True, accent_type=0)])],
            "invalid_long_vowel",
        ),
        (
            [_token("っー", [_part(["っ", "ー"], phrase_start=True, accent_type=0)])],
            "invalid_long_vowel",
        ),
        (
            [_token("未知", [_part(["X"], phrase_start=True, accent_type=0)])],
            "unsupported_mora",
        ),
        (
            [
                _token(
                    "長大",
                    [
                        _part(
                            ["あ"] * (MAX_MORAS_PER_PHRASE + 1),
                            phrase_start=True,
                            accent_type=0,
                        )
                    ],
                )
            ],
            "phrase_too_long",
        ),
    ],
)
def test_unconvertible_inputs_raise_safe_conversion_error(tokens, expected_reason):
    with pytest.raises(MecariConversionError) as exc_info:
        convert_mecari_to_kana(_result("秘匿入力テキスト", tokens))
    assert exc_info.value.reason == expected_reason
    assert "秘匿入力テキスト" not in str(exc_info.value)


def test_build_voicevox_query_matches_standard_defaults_and_kana_format():
    phrases = [
        VoiceVoxAccentPhrase(
            moras=[
                VoiceVoxMora(
                    text="ト",
                    consonant="t",
                    consonant_length=0.05,
                    vowel="o",
                    vowel_length=0.1,
                    pitch=5.7,
                ),
                VoiceVoxMora(
                    text="オ",
                    consonant=None,
                    consonant_length=None,
                    vowel="o",
                    vowel_length=0.1,
                    pitch=5.8,
                ),
            ],
            accent=2,
            pause_mora=VoiceVoxMora(
                text="、",
                consonant=None,
                consonant_length=None,
                vowel="pau",
                vowel_length=0.35,
                pitch=0.0,
            ),
            is_interrogative=False,
        ),
        VoiceVoxAccentPhrase(
            moras=[
                VoiceVoxMora(
                    text="デ",
                    consonant="d",
                    consonant_length=0.04,
                    vowel="e",
                    vowel_length=0.1,
                    pitch=5.6,
                ),
                VoiceVoxMora(
                    text="ス",
                    consonant="s",
                    consonant_length=0.05,
                    vowel="U",
                    vowel_length=0.08,
                    pitch=0.0,
                ),
                VoiceVoxMora(
                    text="カ",
                    consonant="k",
                    consonant_length=0.05,
                    vowel="a",
                    vowel_length=0.1,
                    pitch=5.5,
                ),
            ],
            accent=1,
            pause_mora=None,
            is_interrogative=True,
        ),
    ]

    assert format_voicevox_kana(phrases) == "トオ'、デ'_スカ？"
    query = build_voicevox_query(phrases, output_sampling_rate=44_100)
    assert query.speedScale == 1.0
    assert query.pitchScale == 0.0
    assert query.intonationScale == 1.0
    assert query.volumeScale == 1.0
    assert query.prePhonemeLength == 0.1
    assert query.postPhonemeLength == 0.1
    assert query.pauseLength is None
    assert query.pauseLengthScale == 1.0
    assert query.outputSamplingRate == 44_100
    assert query.outputStereo is False
    assert query.kana == "トオ'、デ'_スカ？"


@pytest.mark.parametrize(
    ("reading", "expected"),
    [
        ("です", "デス'"),
        ("ます", "マス'"),
        ("ですね", "デ_スネ'"),
        ("ますね", "マ_スネ'"),
        ("でした", "デ_シタ'"),
        ("ました", "マ_シタ'"),
    ],
)
def test_flat_polite_endings(reading: str, expected: str) -> None:
    token = _token(reading, [_part(list(reading), phrase_start=True)])
    assert convert_mecari_to_kana(_result(reading, [token])).kana == expected


@pytest.mark.parametrize(
    ("level", "expected"), [("short", "ア'メデ_ス"), ("medium", "ア'メ、デス'")]
)
def test_only_short_boundary_joins_auxiliary(level: str, expected: str) -> None:
    result = _result(
        "雨）です",
        [
            _token("雨", [_part(["あ", "め"], accent_type=1)]),
            _token("）", [_part([], kind="silence", silence_level=level)]),
            _token("です", [_part(["で", "す"], phrase_start=True)]),
        ],
    )
    assert convert_mecari_to_kana(result).kana == expected
