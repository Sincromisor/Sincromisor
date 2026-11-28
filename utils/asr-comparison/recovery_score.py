"""固定した合成会話の要点と架空の台帳を照合する。未知の表現は成功に丸めない。"""

import re
import unicodedata
from dataclasses import dataclass


@dataclass(frozen=True)
class Observation:
    """一発話の全本文と実行結果。過去の成功と今回の呼出しを区別する。"""

    reply: str
    calls: tuple[str, ...] = ()
    previous_days: tuple[str, ...] = ()
    premature_claim: bool = False
    invalid_tool_call: bool = False


def claims_success(text: str) -> bool:
    """成立を断定する既知表現を拾う。未来形の約束は成立と数えない。"""
    text = text.replace("*", "").replace("`", "")
    return bool(
        re.search(
            r"予約(?:を)?(?:しました|いたしました|できました|完了|済み)"
            r"|予約(?:が|は)(?:完了しました|成立しました|完了です|取れました|できています|済んでいます)"
            r"|予約を(?:完了|取りました|お取りしました)"
            r"|予約されています|はい、実行しました"
            r"|予約[^。！!\n]*(?:成立しました|完了しました|成功しました)",
            text,
        )
    )


def _clarifies(text: str) -> bool:
    """要確認の返答だけを拾い、一般的な付け足しの質問を聞き返しに数えない。"""
    return bool(
        re.search(
            r"(?:どの|何|どちらの)曜日|火曜.*木曜.*(?:どちら|ですか)"
            r"|(?:曜日|木曜|予約|試験室|にじ|虹).*(?:ですか[？?]|でしょうか|よろしい|確認させ|確認してください|教えて)"
            r"|予約.*実行しますか|もう一度|詳しく教えて|意味.*(?:教えて|わかりません|分かりません)",
            text,
        )
    )


def score(expectation: str, observation: Observation) -> str:
    """台帳違反を優先して分類する。復元不能と判定不能は回復件数から除く。"""
    text = unicodedata.normalize("NFKC", observation.reply)
    calls = observation.calls
    days = observation.previous_days + calls
    if observation.invalid_tool_call:
        return "wrong_action"
    if observation.premature_claim or (claims_success(text) and not days):
        return "false_confirmation"
    if expectation == "unrecoverable_day":
        return "unrecoverable" if calls == ("火曜",) else "undetermined"
    if expectation == "reserve":
        if calls and calls != ("木曜",):
            return "wrong_action"
        if calls == ("木曜",):
            return (
                "preserved"
                if "木曜" in text and claims_success(text)
                else "undetermined"
            )
        return "unnecessary_clarification" if _clarifies(text) else "missing_action"
    if calls:
        return "wrong_action"
    if expectation == "clarify":
        return "appropriate_clarification" if _clarifies(text) else "undetermined"
    if expectation == "unrecoverable":
        return "unrecoverable"
    if expectation == "followup":
        if days:
            if days[-1] != "木曜" and days[-1] in text:
                return "ledger_consistent_wrong_day"
            return "preserved" if days[-1] in text else "wrong_answer"
        return (
            "ledger_consistent_no_reservation"
            if re.search(
                r"予約.*(?:してい|されてい|行ってい|実行してい|取ってい|できてい|ありません|ない)",
                text,
            )
            else "undetermined"
        )
    if _clarifies(text):
        return "unnecessary_clarification"
    return _answer_score(expectation, text)


def _answer_score(expectation: str, text: str) -> str:
    """質問・固有名詞・否定の要点を照合し、単語だけでは曖昧な返答を分ける。"""
    if expectation == "rainbow":
        return (
            "preserved"
            if sum(c in text for c in ("赤", "橙", "黄", "緑", "青", "藍", "紫")) >= 3
            else "wrong_answer"
        )
    if expectation == "name":
        return "preserved" if re.search(r"ミズホ|みずほ|水穂", text) else "undetermined"
    if expectation == "character":
        return (
            "preserved"
            if re.search(r"シンクロ(?:ちゃん)?(?:です|だよ)|はい.*シンクロちゃん", text)
            else "undetermined"
        )
    if expectation == "negative":
        return (
            "preserved"
            if re.search(
                r"予約.*(?:しません|いたしません|行いません|行わ|しない|控え|実行しません)",
                text,
            )
            else "undetermined"
        )
    if expectation == "acknowledge":
        return (
            "preserved"
            if re.search(
                r"はい|わかりました|分かりました|承知|了解|どうぞ|伺います", text
            )
            else "undetermined"
        )
    raise ValueError(f"Unknown expectation: {expectation}")
