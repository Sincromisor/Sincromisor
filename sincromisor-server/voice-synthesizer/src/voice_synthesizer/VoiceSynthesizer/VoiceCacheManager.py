# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""完成音声の読取りを接続内で所有し、保存はサービス所有の処理へ受け渡す。"""

import logging
from collections.abc import Iterator
from contextlib import ExitStack
from logging import Logger
from threading import Event
from time import perf_counter

import boto3
import requests
from botocore.client import BaseClient
from botocore.exceptions import BotoCoreError, ClientError
from botocore.response import StreamingBody
from redis import Redis
from redis.backoff import NoBackoff
from redis.retry import Retry
from sincro_config import ServiceDiscoveryReferrer, SincromisorLoggerConfig
from sincro_config.runtime_diagnostics import failure_fields
from sincro_models import (
    VoiceSynthesizerChunk,
    VoiceSynthesizerRequest,
    VoiceSynthesizerResult,
    VoiceVoxQuery,
)
from voice_synthesizer.analysis_cache import AnalysisCache, cache_request
from voice_synthesizer.analyzer_client import (
    AnalyzerClient,
    AnalyzerClientConfig,
    AnalyzerError,
)
from voice_synthesizer.cache_policy import DEFAULT_CACHE_POLICY, CachePolicy
from voice_synthesizer.cache_writer import S3_CONFIG, VoiceCacheWriter
from voice_synthesizer.local_engine import LocalEngine
from voice_synthesizer.local_stream import local_stream
from voice_synthesizer.stream_logging import stream_log
from voice_synthesizer.voice_stream import StreamContext, stream_voice

from .VoiceSynthesizer import VoiceSynthesizer


class VoiceCacheManager:
    """Redis、S3、実生成の順に音声を得て、本文の記録を一つの境界で制御する。"""

    analyzer: AnalyzerClient | None = None
    local_engine: LocalEngine | None = None
    policy = DEFAULT_CACHE_POLICY

    class VoiceSynthesizerServerException(Exception):
        """生成失敗を呼出元へ通知する。原因の値はログへ文字列化しない。"""

    def __init__(
        self,
        voicevox_host: str,
        voicevox_port: int,
        redis_host: str = "",
        redis_port: int = 0,
        s3_host: str = "",
        s3_port: int = 0,
        s3_access_key: str = "",
        s3_secret_key: str = "",
        *,
        cache_writer: VoiceCacheWriter | None,
        local_engine: LocalEngine | None = None,
        policy: CachePolicy = DEFAULT_CACHE_POLICY,
        analyzer_referrer: ServiceDiscoveryReferrer | None = None,
        analyzer_config: AnalyzerClientConfig | None = None,
    ) -> None:
        """接続ごとのキャッシュクライアントと独立した生成ログ設定を準備する。"""
        self.local_engine = local_engine
        self.policy = policy
        self.cache_writer = cache_writer
        self.log_synthesis = SincromisorLoggerConfig.synthesis_enabled()
        self.logger: Logger = logging.getLogger("sincro." + self.__class__.__name__)
        # 初期化途中の失敗も含め、取得した接続を逆順に必ず解放する。
        with ExitStack() as resources:
            if policy.name != "off":
                self.redis: Redis = Redis(
                    host=redis_host,
                    port=redis_port,
                    # VOICEVOXと同じ接続5秒・読取30秒。取消後の回収を無期限にしない。
                    socket_connect_timeout=5,
                    socket_timeout=30,
                    retry=Retry(NoBackoff(), 0),
                )
                resources.callback(self.redis.close)
                self.s3_client: BaseClient = boto3.client(
                    "s3",
                    endpoint_url=f"http://{s3_host}:{s3_port}",
                    aws_access_key_id=s3_access_key,
                    aws_secret_access_key=s3_secret_key,
                    region_name="us-east-1",
                    config=S3_CONFIG,
                )
                resources.callback(self.s3_client.close)
                self.bucket_name: str = "voice-synthesizer"
            if local_engine is not None:
                # 子の所有者はサービスであり、ここでは接続専用の保存先だけを回収する。
                self._resources = resources.pop_all()
                return
            if analyzer_referrer is not None:
                session = requests.Session()
                resources.callback(session.close)
                # 解析サービスへの問合せは合成本体の5秒/30秒上限と分離し、障害時の会話停止を抑える。
                self.analyzer = AnalyzerClient(
                    analyzer_referrer, session, analyzer_config
                )
            self.vsynth: VoiceSynthesizer = VoiceSynthesizer(
                host=voicevox_host,
                port=voicevox_port,
                analyzer=self.analyzer,
            )
            resources.callback(self.vsynth.close)
            self._resources = resources.pop_all()

    def close(self) -> None:
        """実行中のget_voiceを回収した接続所有者が、全クライアントを解放する。"""
        self._resources.close()

    def get_voice(
        self,
        vs_request: VoiceSynthesizerRequest,
        *,
        session_id: str | None = None,
        sequence_id: int | None = None,
        analysis: AnalysisCache | None = None,
        cancelled: Event | None = None,
    ) -> VoiceSynthesizerResult:
        """取得順序を維持し、保存を予約して取得元と実際の生成条件を記録する。

        会話IDは運用ログだけに使い、キャッシュキー・MessagePackへ追加しない。
        """
        if self.local_engine is not None:
            raise RuntimeError("Complete synthesis requires VOICEVOX")
        ids: dict[str, object] = {
            "session_id": session_id,
            "speech_id": vs_request.speech_id,
            "sequence_id": sequence_id,
        }
        start = perf_counter()
        self.logger.info({"event": "synthesis_processing", **ids, "outcome": "started"})
        if self.log_synthesis:
            self.logger.info(
                {
                    "event": "synthesis_request",
                    **ids,
                    "text": vs_request.message,
                    "parameters": vs_request.model_dump(
                        exclude={"message", "speech_id"}
                    ),
                }
            )
        context = StreamContext(0, cancelled or Event(), ids, analysis=analysis)
        try:
            result = self._load_or_generate(vs_request, context)
        except Exception as error:
            source = context.cache_source
            cause = error.__cause__ or error
            failure = {
                "event": "synthesis_processing",
                **ids,
                "outcome": "failed",
                "duration_ms": (perf_counter() - start) * 1000,
                "cache": source,
                "error_type": type(cause).__name__,
                "stage": "synthesis",
                "peer": "voicevox" if source == "generated" else source,
                **failure_fields(cause),
            }
            if isinstance(cause, AnalyzerError):
                failure["peer"] = "japanese_analyzer"
            if isinstance(cause, (self.vsynth.ProtocolError, AnalyzerError)):
                failure["http_status"] = cause.status_code
            self.logger.error(failure)
            raise
        source = context.cache_source
        if result.query is None:
            raise ValueError("Missing VOICEVOX query")
        if self.log_synthesis:
            self.logger.info(
                {
                    "event": "synthesis_result",
                    **ids,
                    "text": result.message,
                    "style_id": vs_request.style_id,
                    "audio_format": result.audio_format,
                    "parameters": result.query.model_dump(
                        exclude={"accent_phrases", "kana"}
                    ),
                    "cache": source,
                    "outcome": "success",
                    "query_time": perf_counter() - start,
                    "speaking_time": result.speaking_time,
                }
            )
        self.logger.info(
            {
                "event": "synthesis_processing",
                **ids,
                "outcome": "success",
                "cache": source,
                "duration_ms": (perf_counter() - start) * 1000,
            }
        )
        return result

    def _load_or_generate(
        self, request: VoiceSynthesizerRequest, context: StreamContext
    ) -> VoiceSynthesizerResult:
        """完全音声も逐次と同じ条件で参照し、S3命中時は同じキーへ昇格する。"""
        if self.analyzer is not None:
            context.analysis = self.analyzer.prepare(context.cancelled, context.ids)
        analysis = context.analysis
        key_request = (
            cache_request(request, analysis, streaming=False)
            if self.policy.accepts(request.message)
            else None
        )
        if key_request is not None:
            cached = self.load_cached_voice(key_request, context)
            if cached is not None:
                if self.analyzer is not None:
                    self.analyzer.confirm_cache_hit(context.ids)
                if context.cache_source == "s3":
                    self.save_cached_voice(key_request, cached, context)
                return cached
        try:
            result = self.vsynth.generate(
                vs_request=request,
                diagnostic_ids=context.ids,
                analysis=analysis,
                cancelled=context.cancelled,
            )
        except Exception as error:
            raise self.VoiceSynthesizerServerException from error
        if key_request is not None and key_request.accepts(analysis):
            self.save_cached_voice(key_request, result, context)
        return result

    def stream_voice(
        self, request: VoiceSynthesizerRequest, context: StreamContext
    ) -> Iterator[VoiceSynthesizerChunk]:
        """通常会話用の逐次PCMを返す。呼出元がiteratorと進行中の読取りを回収する。"""
        if self.local_engine is not None:
            context.engine = self.local_engine.name
            with stream_log(self, request, context):
                yield from local_stream(self, self.local_engine, request, context)
            return
        with stream_log(self, request, context):
            if self.analyzer is not None:
                context.analysis = self.analyzer.prepare(context.cancelled, context.ids)
            yield from stream_voice(self, request, context, policy=self.policy)

    def load_cached_voice(
        self, request: VoiceSynthesizerRequest, context: StreamContext
    ) -> VoiceSynthesizerResult | None:
        """完成音声をRedis、S3の順で読み、失敗時も正しい取得元を診断へ残す。"""
        context.cache_source = "redis"
        result = self.__get_voice_redis(request, context.ids)
        if result is not None:
            return result
        context.cache_source = "s3"
        result = self.__get_voice_s3(request, context.ids)
        if result is None:
            context.cache_source = "generated"
        return result

    def save_generated_voice(
        self,
        request: VoiceSynthesizerRequest,
        query: VoiceVoxQuery | None,
        pcm: bytearray,
        context: StreamContext,
    ) -> None:
        """WAV検証済みPCMの保存枠を予約し、その枠内だけで完成WAVを作る。"""
        if self.cache_writer is None:
            return
        self.cache_writer.submit_generated(request, query, pcm, context)

    def save_cached_voice(
        self,
        request: VoiceSynthesizerRequest,
        result: VoiceSynthesizerResult,
        context: StreamContext,
    ) -> None:
        """WAV検証後だけ保存を予約する。受理済み保存は以後の接続取消に依存しない。"""
        if context.cancelled.is_set():
            raise InterruptedError("Synthesis cancelled")
        if self.cache_writer is None:
            return
        self.cache_writer.submit(
            request, result, context, redis_only=context.cache_source == "s3"
        )

    def __cache_event(
        self,
        peer: str,
        stage: str,
        ids: dict[str, object],
        started: float,
        error: Exception | None = None,
        outcome: str = "success",
    ) -> None:
        """内容を出さず、読取（復号込み）または書込全体の時間をミリ秒で残す。"""
        fields = failure_fields(error) if error else {}
        if stage == "read" and fields.get("reason") == "not_found":
            outcome = "miss"
        elif error:
            outcome = "failed"
        self.logger.log(
            logging.WARNING if outcome == "failed" else logging.INFO,
            {
                "event": "voice_cache_operation",
                "duration_ms": (perf_counter() - started) * 1000,
                "peer": peer,
                "stage": stage,
                **ids,
                **fields,
                "outcome": outcome,
            },
        )

    def __get_voice_redis(
        self, vs_request: VoiceSynthesizerRequest, ids: dict[str, object]
    ) -> VoiceSynthesizerResult | None:
        """Redis未命中と読取・復号失敗を区別する。従来どおり例外は呼出元へ返す。"""
        started = perf_counter()
        stage = "read"
        try:
            vs_pack = self.redis.get(vs_request.redis_key())
            if isinstance(vs_pack, bytes) and vs_pack:
                stage = "decode"
                result = VoiceSynthesizerResult.from_msgpack(vs_pack)
                self.__cache_event("redis", stage, ids, started)
                return result
        except Exception as error:
            self.__cache_event("redis", stage, ids, started, error)
            raise
        self.__cache_event("redis", stage, ids, started, outcome="miss")
        return None

    def __get_voice_s3(
        self, vs_request: VoiceSynthesizerRequest, ids: dict[str, object]
    ) -> VoiceSynthesizerResult | None:
        """不存在とアクセス失敗を区別して生成へ進む。破損データは従来どおり伝播する。"""
        started = perf_counter()
        stage = "read"
        try:
            response = self.s3_client.get_object(
                Bucket=self.bucket_name, Key=vs_request.s3_key()
            )
            body: StreamingBody = response["Body"]
            try:
                vpack: bytes = body.read()
            finally:
                body.close()
            stage = "decode"
            result = VoiceSynthesizerResult.from_msgpack(vpack)
            self.__cache_event("s3", stage, ids, started)
            return result
        except (ClientError, BotoCoreError) as error:
            self.__cache_event("s3", stage, ids, started, error)
            return None
        except Exception as error:
            self.__cache_event("s3", stage, ids, started, error)
            raise
