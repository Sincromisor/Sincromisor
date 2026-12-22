# ruff: noqa: PT009
import logging
import unittest
from importlib import import_module
from pathlib import Path
from unittest.mock import patch

from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor


class FakeMorpheme:
    def __init__(
        self,
        surface: str,
        reading: str,
        pos0: str = "名詞",
    ) -> None:
        self._surface = surface
        self._reading = reading
        self._pos0 = pos0

    def surface(self) -> str:
        return self._surface

    def reading_form(self) -> str:
        return self._reading

    def part_of_speech(self) -> list[str]:
        return [self._pos0]


class FakeTokenizer:
    def __init__(self, mapping: dict[str, list[FakeMorpheme]]) -> None:
        self.mapping = mapping

    def tokenize(
        self, text: str, *, out: list[FakeMorpheme] | None = None
    ) -> list[FakeMorpheme]:
        if out is None:
            out = []
        out[:] = self.mapping.get(text, [])
        return out


class RecognizerPostProcessorTest(unittest.TestCase):
    def test_empty_dictionary_does_not_initialize_tokenizer(self) -> None:
        module = import_module("sincro_recognizer.recognizer_post_processor")
        with patch.object(module, "SudachiDictionary") as dictionary:
            processor = RecognizerPostProcessor(ProperNounDictionary.empty())
        dictionary.assert_not_called()
        self.assertFalse(processor.enabled)

    def test_tokenizer_failure_disables_optional_correction(self) -> None:
        module = import_module("sincro_recognizer.recognizer_post_processor")
        with (
            patch.object(module, "SudachiDictionary", side_effect=OSError("missing")),
            self.assertLogs("sincro.RecognizerPostProcessor", level="WARNING"),
        ):
            processor = RecognizerPostProcessor(self.dictionary)
        self.assertFalse(processor.enabled)
        original = [("元の認識", 0.5)]
        self.assertEqual(processor.apply(original).corrected_result, tuple(original))

    def setUp(self) -> None:
        fixture_path = Path(__file__).with_name("fixtures") / "proper_nouns.csv"
        self.dictionary = ProperNounDictionary.load_from_csv_with_logger(
            csv_path=fixture_path,
            logger=logging.getLogger("test"),
        )

    def test_apply_replaces_unique_yomi_match_on_morpheme_boundaries(self) -> None:
        tokenizer = FakeTokenizer(
            {
                "しんくろみそーるが好きです": [
                    FakeMorpheme("しんくろ", "シンクロ"),
                    FakeMorpheme("みそーる", "ミソール"),
                    FakeMorpheme("が", "ガ", pos0="助詞"),
                    FakeMorpheme("好き", "スキ"),
                    FakeMorpheme("です", "デス", pos0="助動詞"),
                ],
            }
        )
        processor = RecognizerPostProcessor(self.dictionary, tokenizer=tokenizer)

        result = processor.apply(
            [("しんくろみそーる", 0.9), ("が", 1.0), ("好き", 0.8), ("です", 1.0)]
        )

        self.assertEqual(result.raw_text, "しんくろみそーるが好きです")
        self.assertEqual(result.corrected_text, "Sincromisorが好きです")
        self.assertTrue(result.changed)
        self.assertEqual(result.corrected_result[0][0], "Sincromisorが好きです")
        self.assertEqual(len(result.matches), 1)
        self.assertEqual(result.matches[0].surface_after, "Sincromisor")
        self.assertEqual(result.deferred_matches, ())

    def test_correction_preserves_missing_score_in_mixed_result(self) -> None:
        tokenizer = FakeTokenizer(
            {
                "しんくろみそーるです": [
                    FakeMorpheme("しんくろみそーる", "シンクロミソール"),
                    FakeMorpheme("です", "デス", pos0="助動詞"),
                ]
            }
        )
        processor = RecognizerPostProcessor(self.dictionary, tokenizer=tokenizer)
        result = processor.apply([("しんくろみそーる", None), ("です", 0.9)])
        self.assertEqual(result.corrected_result, (("Sincromisorです", None),))

    def test_apply_does_not_replace_non_boundary_partial_match(self) -> None:
        tokenizer = FakeTokenizer(
            {
                "しんくろみそーるっぽい": [
                    FakeMorpheme("しんくろみそーるっぽい", "シンクロミソールッポイ"),
                ],
            }
        )
        processor = RecognizerPostProcessor(self.dictionary, tokenizer=tokenizer)

        result = processor.apply([("しんくろみそーるっぽい", 0.9)])

        self.assertEqual(result.corrected_text, "しんくろみそーるっぽい")
        self.assertFalse(result.changed)
        self.assertEqual(result.matches, ())
        self.assertEqual(result.deferred_matches, ())

    def test_apply_defers_ambiguous_yomi(self) -> None:
        tokenizer = FakeTokenizer(
            {
                "たぶんね": [
                    FakeMorpheme("たぶん", "タブン"),
                    FakeMorpheme("ね", "ネ", pos0="助詞"),
                ],
            }
        )
        processor = RecognizerPostProcessor(self.dictionary, tokenizer=tokenizer)

        result = processor.apply([("たぶんね", 0.9)])

        self.assertEqual(result.corrected_text, "たぶんね")
        self.assertFalse(result.changed)
        self.assertEqual(result.matches, ())
        self.assertEqual(result.deferred_yomi, ("たぶんね",))
        self.assertEqual(len(result.deferred_matches), 1)
        deferred_match = result.deferred_matches[0]
        self.assertEqual(deferred_match.normalized_yomi, "たぶんね")
        self.assertEqual(
            deferred_match.reason,
            "multiple_candidates_for_same_yomi",
        )
        self.assertEqual(
            [candidate.surface for candidate in deferred_match.candidates],
            ["タブンネ", "たぶんね"],
        )
        self.assertEqual(deferred_match.context_hint.left_surfaces, ())
        self.assertEqual(deferred_match.context_hint.right_surfaces, ())

    def test_apply_keeps_context_hint_for_mixed_sentence(self) -> None:
        tokenizer = FakeTokenizer(
            {
                "タブンネはヒヤリングポケモンですたぶんね": [
                    FakeMorpheme("タブンネ", "タブンネ"),
                    FakeMorpheme("は", "ハ", pos0="助詞"),
                    FakeMorpheme("ヒヤリング", "ヒヤリング"),
                    FakeMorpheme("ポケモン", "ポケモン"),
                    FakeMorpheme("です", "デス", pos0="助動詞"),
                    FakeMorpheme("たぶん", "タブン"),
                    FakeMorpheme("ね", "ネ", pos0="助詞"),
                ],
            }
        )
        processor = RecognizerPostProcessor(self.dictionary, tokenizer=tokenizer)

        result = processor.apply([("タブンネはヒヤリングポケモンですたぶんね", 0.9)])

        self.assertEqual(
            result.corrected_text, "タブンネはヒヤリングポケモンですたぶんね"
        )
        self.assertEqual(result.deferred_yomi, ("たぶんね",))
        self.assertEqual(len(result.deferred_matches), 2)
        self.assertEqual(
            result.deferred_matches[0].context_hint.right_surfaces,
            ("は", "ヒヤリング"),
        )
        self.assertEqual(
            result.deferred_matches[1].context_hint.left_surfaces,
            ("ポケモン", "です"),
        )


def test_real_sudachi_reuses_output_without_mutating_results():
    import warnings

    from sudachipy import Dictionary, SplitMode

    class PreviousTokenizer:
        def __init__(self):
            self.tokenizer = Dictionary(dict="full").tokenizer()

        def tokenize(self, text, *, out=None):
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", DeprecationWarning)
                return self.tokenizer.tokenize(text, mode=SplitMode.C)

    dictionary = ProperNounDictionary.load_from_csv_with_logger(
        Path(__file__).with_name("fixtures") / "proper_nouns.csv",
        logging.getLogger("test"),
    )
    previous = RecognizerPostProcessor(dictionary, tokenizer=PreviousTokenizer())
    current = RecognizerPostProcessor(dictionary)
    output = current.morphemes
    first = None
    for text in [
        "しんくろみそーるが好きです",
        "タブンネはヒヤリングポケモンですたぶんね",
        "",
        "今日は晴れです",
    ]:
        expected = previous.apply([(text, 0.9)])
        actual = current.apply([(text, 0.9)])
        assert actual == expected
        assert current.morphemes is output
        if first is None:
            first = actual
            first_value = repr(actual)
        assert repr(first) == first_value
