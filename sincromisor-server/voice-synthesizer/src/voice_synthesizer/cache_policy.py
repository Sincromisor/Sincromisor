"""音声を保存・再利用する条件を逐次合成と完全音声で共有する。"""

from dataclasses import dataclass
from typing import Literal, TypedDict

type PolicyName = Literal["all", "short", "off"]


@dataclass(frozen=True)
class CachePolicy:
    """短文判定は読みへの変換前に、要求の本文をそのまま数える。"""

    name: PolicyName = "all"
    max_chars: int = 16

    def accepts(self, message: str) -> bool:
        """既存の解析版や取消の検査に先立って、処理対象を絞る。"""
        return self.name == "all" or (
            self.name == "short" and len(message) <= self.max_chars
        )


DEFAULT_CACHE_POLICY = CachePolicy()


class CacheAddress(TypedDict):
    """読み出しと保存で共通の、発見済みの保存先。"""

    redis_host: str
    redis_port: int
    s3_host: str
    s3_port: int
    s3_access_key: str
    s3_secret_key: str
