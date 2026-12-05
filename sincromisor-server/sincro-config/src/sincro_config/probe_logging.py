"""Uvicornのアクセス記録を出力先へ配る前に分類し、固定の診断項目だけを渡す。"""

import logging
import time
from datetime import UTC, datetime
from threading import Lock
from typing import Self

_SERVICES = {
    "SpeechExtractor",
    "SpeechRecognizer",
    "SpeechRecognizerCPU",
    "SpeechRecognizerGemma",
    "TextProcessor",
    "VoiceSynthesizer",
}
# 採用版Uvicornが応答開始時に出す、引数を展開する前の書式。
_ACCESS_FORMAT = '%s - "%s %s HTTP/%s" %d'


class ProbeAccessFilter(logging.Filter):
    """自サービスの成功回数をプロセス内で保持し、失敗・復旧は即時に記録する。"""

    def __init__(self, service: str | None = None):
        super().__init__()
        self.service = service if service in _SERVICES else None
        self.path = f"/api/v1/{self.service}/statuses" if self.service else None
        self.lock = Lock()
        self.failed = False
        self.count = 0
        self.started = 0.0
        self.first = self.last = ""

    @classmethod
    def configure(cls, service: str | None = None) -> Self:
        """dictConfigの再適用時は前回の集計器だけを外し、新しいサービスの観測を始める。"""
        logger = logging.getLogger("uvicorn.access")
        for current in logger.filters[:]:
            if isinstance(current, cls):
                logger.removeFilter(current)
        return cls(service)

    def filter(self, record: logging.LogRecord) -> bool:
        """未知の雛形は既存の第三者ログ処理へ戻す。認識した引数も出力へ複製しない。"""
        args = record.args
        if (
            record.msg != _ACCESS_FORMAT
            or not isinstance(args, tuple)
            or len(args) != 5
        ):
            return True
        client, method, path, version, status = args
        if (
            not isinstance(client, str)
            or not isinstance(method, str)
            or not isinstance(path, str)
            or not isinstance(status, int)
            or isinstance(status, bool)
            or not 100 <= status <= 599
            or version not in ("1.0", "1.1", "2", "2.0", "3")
            or not path.startswith("/")
            or not method.isascii()
            or not method.isalpha()
            or not method.isupper()
        ):
            return True
        success = 200 <= status < 300
        if method == "GET" and path == self.path:
            with self.lock:
                self._probe(status, success, record.created)
        elif not success:
            logging.getLogger("sincro.access").log(
                logging.ERROR if status >= 500 else logging.WARNING,
                {"event": "http_request_failed", "http_status": status},
            )
        else:
            return True
        return False

    def _probe(self, status: int, success: bool, created: float) -> None:
        """単調時計で要約時期を判定し、障害の直前にも保留した成功分を出力する。"""
        log = logging.getLogger("sincro.access")
        fields = {"event": "health_probe", "probe_target": self.service}
        if not success or self.failed:
            if self.count:
                self._summary(fields)
            log.log(
                logging.INFO if success else logging.ERROR,
                {
                    **fields,
                    "outcome": "recovered" if success else "failure",
                    "http_status": status,
                },
            )
            self.failed = not success
            return
        now = time.monotonic()
        self.last = datetime.fromtimestamp(created, UTC).isoformat()
        if not self.count:
            self.first = self.last
            self.started = now
        self.count += 1
        # 正常応答が続く間は5分ごとに出す。プロセス終了時に未出力の期間は失効する。
        if now - self.started >= 300:
            self._summary(fields)

    def _summary(self, fields: dict) -> None:
        logging.getLogger("sincro.access").info(
            {
                **fields,
                "outcome": "summary",
                "success_count": self.count,
                "period_start": self.first,
                "period_end": self.last,
            }
        )
        self.count = 0
