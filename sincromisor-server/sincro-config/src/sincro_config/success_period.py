"""死活確認とサービス登録の診断ログで、連続した成功を5分単位にまとめる。"""

from datetime import datetime
from time import monotonic

_SUMMARY_INTERVAL_SECONDS = 300


class SuccessPeriod:
    """一つの監視対象の未出力分を保持する。複数スレッドからの操作は呼び出し側で直列化する。"""

    def __init__(self) -> None:
        self._count = 0
        self._started = 0.0
        self._first = self._last = ""

    def record(self, observed_at: datetime) -> bool:
        """UTCの発生時刻を記録し、最初の成功から単調時計で5分経過したら真を返す。"""
        now = monotonic()
        self._last = observed_at.isoformat()
        if not self._count:
            self._first = self._last
            self._started = now
        self._count += 1
        return now - self._started >= _SUMMARY_INTERVAL_SECONDS

    def take_summary(self) -> dict[str, int | str] | None:
        """期間満了または状態変化時に未出力分を取り出す。空の期間はログに残さない。"""
        if not self._count:
            return None
        summary = {
            "success_count": self._count,
            "period_start": self._first,
            "period_end": self._last,
        }
        self._count = 0
        return summary
