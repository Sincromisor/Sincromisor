"""同じブラウザー内の区間と、サービスの時計へ対応付けた区間を区別する。"""

from input_validity import input_validity
from trial_clock import browser_to_host, map_wall


def playback_intervals(
    turn: dict, endpoint: dict | None, voice: dict | None, samples: list[dict]
) -> dict:
    """処理段階とブラウザーの時計が因果順に対応する場合だけ遅延を返す。"""
    phrase, audio = turn["first_phrase"], turn["audio_start"]
    validity = input_validity(turn)
    voiced = validity.get("last_voiced")
    last = browser_to_host(voiced["browser_ms"], turn) if voiced else None
    end = map_wall(endpoint["wall_ms"], samples) if endpoint else None
    first = browser_to_host(phrase["browser_ms"], turn) if phrase else None
    voice_host = map_wall(voice["wall_ms"], samples) if voice else None
    # 最短往復の中点でも非対称な通信待ちが残る。前後2点の半往復幅の大きい方を
    # 対応付け誤差として示す（点間の時計は線形）。明らかな順序逆転は欠測のままにする。
    clocks = [turn.get("clock_before"), turn.get("clock_after")]
    uncertainty = (
        max(c["round_trip_ms"] for c in clocks if c is not None) / 2
        if all(c and "round_trip_ms" in c for c in clocks)
        else None
    )
    onset_delay = phrase_delay = None
    alignment = "unobserved_or_clock_discontinuity"
    if (
        end is not None
        and voice_host is not None
        and first is not None
        and uncertainty is not None
        and end <= voice_host <= first + uncertainty
        and end <= first
    ):
        phrase_delay = first - end
        if last is not None and last <= end:
            onset_delay = end - last
            alignment = "ordered" if voice_host <= first else "within_clock_uncertainty"
    return {
        "clock_alignment": alignment,
        "input_validity": validity,
        "audio_attribution": "overlap_unseparated"
        if turn.get("overlapping")
        else "single_response",
        "browser_clock_uncertainty_ms": uncertainty,
        "input_clock_uncertainty_ms": voiced["uncertainty_ms"] if voiced else None,
        "last_voiced_to_endpoint_ms": onset_delay,
        "endpoint_to_browser_phrase_ms": phrase_delay,
        "phrase_to_output_ms": audio["browser_ms"] - phrase["browser_ms"]
        if audio
        and phrase
        and not turn.get("overlapping")
        and audio["browser_ms"] >= phrase["browser_ms"]
        else None,
    }
