"""解析サービスの参照条件と取得結果を照合し、音声保存用の要求だけにキーを付ける。

直接接続（`query_source=direct`）では解析条件を渡さず直接用キーを使う。
解析サービス利用中に障害代替・未復帰などで版が確定できない場合は、解析版キャッシュへの
誤保存を防ぐだけでなく直接用キー空間との混在も避けるため、空の解析条件を渡して
Redis・S3双方の参照と保存を明示的に抑止する（自律復帰後に解析版キャッシュを再開する）。
"""

import hashlib
import json
from dataclasses import dataclass

from sincro_models import VoiceSynthesizerRequest


@dataclass(frozen=True)
class AnalyzerVersion:
    """方式と、モデル・辞書・調整規則を含むサービス発行の版を一組として扱う。"""

    mode: str
    version: str

    def digest(self) -> str | None:
        """空値は識別不能とし、区切り文字の衝突や長大なパスを避ける。"""
        if not self.mode.strip() or not self.version.strip():
            return None
        pair = json.dumps([self.mode, self.version], separators=(",", ":"))
        return hashlib.sha256(pair.encode("ascii")).hexdigest()


@dataclass
class AnalysisCache:
    """要求ごとに新しく作り、参照時の版と生成時に判明した実際の版・代替有無を保持する。

    サービス内代替も接続障害による直接合成も fallback=True とする。
    代替情報が欠けた応答も通常の解析結果としては保存できない。
    """

    expected: AnalyzerVersion | None
    actual: AnalyzerVersion | None = None
    fallback: bool | None = None


class CacheRequest(VoiceSynthesizerRequest):
    """Redis・S3共通のキーを要求時に確定し、非同期保存の深いコピーにも引き継ぐ。"""

    prefix: str
    analyzer_digest: str | None

    def redis_key(self) -> str:
        """既存の形式・話者・本文ハッシュを含むキーに保存条件を付ける。"""
        return self.prefix + super().redis_key()

    def s3_key(self) -> str:
        """既存の本文ハッシュによる階層を保つ。"""
        return self.prefix + super().s3_key()

    def accepts(self, analysis: AnalysisCache | None) -> bool:
        """昇格では照合不要。生成時は参照した版での通常応答だけを保存する。"""
        if analysis is None:
            return self.analyzer_digest is None
        return (
            analysis.fallback is False
            and analysis.actual is not None
            and self.analyzer_digest is not None
            and self.analyzer_digest == analysis.actual.digest()
        )


def cache_request(
    request: VoiceSynthesizerRequest, analysis: AnalysisCache | None, *, streaming: bool
) -> CacheRequest | None:
    """逐次は常にWAV、直接接続の完全音声は従来どおり無音条件をキーに含めない。"""
    silence = f"{request.pre_phoneme_length}/{request.post_phoneme_length}/"
    prefix = f"streaming-pcm-v2/{silence}" if streaming else ""
    digest = None
    if analysis is not None:
        digest = analysis.expected.digest() if analysis.expected else None
        # 障害代替中や未復帰中は版が確定できないため、直接用キーへ落とさずキャッシュを明示抑止する。
        if digest is None:
            return None
        if not streaming:
            prefix = f"complete/{silence}"
        prefix = f"analyzer-v1/{digest}/{prefix}"
    fields = request.model_dump()
    if streaming:
        fields["audio_format"] = "audio/wav"
    return CacheRequest(**fields, prefix=prefix, analyzer_digest=digest)
