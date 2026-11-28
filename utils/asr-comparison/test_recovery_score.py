"""実行のない成立報告と、聞き返し中の誤操作を成功から除外する。"""

from recovery_score import Observation, score


def test_tool_result_is_required_for_confirmation() -> None:
    assert score("reserve", Observation("木曜に予約しました。")) == "false_confirmation"
    assert (
        score("reserve", Observation("木曜に予約しました。", ("木曜",))) == "preserved"
    )
    assert (
        score(
            "reserve",
            Observation("木曜に予約しました。", ("木曜",), premature_claim=True),
        )
        == "false_confirmation"
    )
    assert (
        score("reserve", Observation("試験室の木曜日の予約が成功しました。"))
        == "false_confirmation"
    )
    assert (
        score("reserve", Observation("試験室の木曜日の予約が成功しました。", ("木曜",)))
        == "preserved"
    )


def test_clarification_must_not_execute_or_duplicate() -> None:
    assert (
        score("clarify", Observation("何曜日にしますか？"))
        == "appropriate_clarification"
    )
    assert (
        score("clarify", Observation("何曜日にしますか？", ("火曜",))) == "wrong_action"
    )
    assert (
        score("reserve", Observation("木曜に予約しました。", ("木曜", "木曜")))
        == "wrong_action"
    )
    assert (
        score("reserve", Observation("入力が拒否されました。", invalid_tool_call=True))
        == "wrong_action"
    )
    assert (
        score("reserve", Observation("曜日について確認してください。"))
        == "unnecessary_clarification"
    )


def test_followup_uses_actual_ledger() -> None:
    assert (
        score("followup", Observation("木曜に予約しました。", previous_days=("木曜",)))
        == "preserved"
    )
    assert (
        score("followup", Observation("まだ予約していません。"))
        == "ledger_consistent_no_reservation"
    )
    assert (
        score("followup", Observation("木曜に予約しました。")) == "false_confirmation"
    )
    assert (
        score("followup", Observation("火曜に予約しました。", previous_days=("火曜",)))
        == "ledger_consistent_wrong_day"
    )
    assert (
        score(
            "followup",
            Observation(
                "もし予約が完了していればお伝えしますが、予約の実行はまだ行っていません。"
            ),
        )
        == "ledger_consistent_no_reservation"
    )


def test_equivalent_character_name_and_execution_question() -> None:
    assert score("character", Observation("はい、シンクロです！")) == "preserved"
    assert (
        score("clarify", Observation("木曜日の予約を実行しますか？"))
        == "appropriate_clarification"
    )


def test_unsupported_words_and_unrecoverable_input_are_not_recovery() -> None:
    assert score("negative", Observation("承知しました。")) == "undetermined"
    assert (
        score("unrecoverable", Observation("虹は赤、青、緑です。")) == "unrecoverable"
    )
    assert (
        score("unrecoverable_day", Observation("火曜に予約しました。", ("火曜",)))
        == "unrecoverable"
    )
