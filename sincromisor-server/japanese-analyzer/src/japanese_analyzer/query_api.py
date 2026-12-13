"""日本語解析サービスのFastAPI境界、応答ヘッダー、失敗分類と秘匿を構成する。"""

import logging
from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from time import monotonic

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, field_validator
from starlette.exceptions import HTTPException as StarletteHTTPException

from .analyzer import (
    AnalyzerNotReadyError,
    AnalyzerUnavailableError,
    QueryAnalyzer,
)
from .voicevox_client import (
    VoiceVoxConnectionError,
    VoiceVoxEndpointUnavailableError,
    VoiceVoxInvalidResponseError,
    VoiceVoxProtocolError,
    VoiceVoxTimeoutError,
)

# クエリ本文のVoiceVoxQuery契約を保ったまま、要求ごとの解析条件を伝える応答ヘッダー。
HEADER_ANALYZER_MODE = "X-Analyzer-Mode"
HEADER_ANALYZER_VERSION = "X-Analyzer-Version"
HEADER_ANALYZER_FALLBACK = "X-Analyzer-Fallback"

# VOICEVOX APIの32bit符号付き整数仕様に合わせた話者ID上限。
MAX_STYLE_ID = 2_147_483_647


class AudioQueryRequest(BaseModel):
    """POST /api/v1/JapaneseAnalyzer/voicevox/audio_query の入力契約。

    型変換による暗黙受理（boolや数値文字列のstyle_id等）や未知項目の混入を防ぎ、
    空文字・空白だけの本文を422として拒否する。
    """

    model_config = ConfigDict(extra="forbid")

    text: StrictStr
    style_id: StrictInt = Field(ge=0, le=MAX_STYLE_ID)

    @field_validator("text")
    @classmethod
    def _reject_blank_text(cls, value: str) -> str:
        """空文字・空白のみ・UTF-8化できない単独サロゲートを拒否し、有効な本文は原文のまま保持する。"""
        if not value.strip():
            raise ValueError("text must not be empty or whitespace-only.")
        try:
            value.encode("utf-8")
        except UnicodeEncodeError as error:
            raise ValueError("text must be valid UTF-8.") from error
        return value


class ErrorResponse(BaseModel):
    """失敗時に返す固定形式のエラー応答。本文・カナ・要求URLを含めない。"""

    error_code: str
    message: str


def _error_json(status_code: int, error_code: str, message: str) -> JSONResponse:
    """固定エラーコードと定型文だけのJSON応答を組み立てる。"""
    payload = ErrorResponse(error_code=error_code, message=message)
    return JSONResponse(
        status_code=status_code, content=payload.model_dump(mode="json")
    )


def _duration_ms(started_at: float) -> float:
    """単調時計の開始時刻からミリ秒単位の経過時間を計算する。"""
    return round((monotonic() - started_at) * 1000.0, 3)


def create_analyzer_app(
    analyzer: QueryAnalyzer,
    *,
    close_on_shutdown: bool = True,
    on_startup: Callable[[], None] | None = None,
) -> FastAPI:
    """日本語解析サービスのFastAPIアプリケーションを組み立てる。

    on_startup を渡した場合はライフサイクル開始時に実行し、
    終了時は close_on_shutdown が真なら analyzer.close() を呼ぶ。
    入力検証失敗・上流失敗・予期せぬ例外のいずれも固定エラー応答へ変換し、
    応答本体や運用ログへ本文・カナ・接続先URLを出さない。
    """
    logger = logging.getLogger("sincro.JapaneseAnalyzer")

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
        """サーバー開始時の初期化と終了時の所有資源解放を行う。"""
        if on_startup is not None:
            on_startup()
        try:
            yield
        finally:
            if close_on_shutdown:
                analyzer.close()

    # 末尾スラッシュ補正の307応答がLocationへクエリー付きURLを反映するのを防ぐ。
    app = FastAPI(lifespan=lifespan, redirect_slashes=False)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        _request: Request, _exc: RequestValidationError
    ) -> JSONResponse:
        """FastAPI既定の422応答が入力値を反映するのを防ぎ、固定エラーだけを返す。"""
        logger.warning(
            {
                "event": "audio_query_request",
                "outcome": "rejected",
                "reason": "invalid_request",
                "http_status": 422,
            }
        )
        return _error_json(
            status_code=422,
            error_code="invalid_request",
            message="Invalid audio query request.",
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(
        _request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        """経路不一致などのHTTP例外でもURLや入力内容を応答へ含めない。"""
        return _error_json(
            status_code=exc.status_code,
            error_code="http_error",
            message="Request failed.",
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(
        _request: Request, exc: Exception
    ) -> JSONResponse:
        """想定外の例外でもスタック情報や本文を応答へ漏らさず500へ閉じる。"""
        logger.error(
            {
                "event": "audio_query_request",
                "outcome": "failed",
                "reason": "internal_error",
                "http_status": 500,
                "exception_type": type(exc).__name__,
            }
        )
        return _error_json(
            status_code=500,
            error_code="internal_error",
            message="Internal analyzer error.",
        )

    @app.get("/api/v1/JapaneseAnalyzer/statuses")
    async def get_status() -> JSONResponse:
        """解析方式の準備完了時は200と方式・版を返し、未準備時は503を返す。"""
        current = analyzer.status()
        body = current.model_dump(mode="json")
        if current.ready and current.analyzer_version is not None:
            return JSONResponse(status_code=200, content=body)
        return JSONResponse(
            status_code=503,
            content={**body, "error_code": "analyzer_not_ready"},
        )

    # 同期HTTPクライアントでイベントループを止めないよう、FastAPIのスレッドプールで実行する。
    @app.post("/api/v1/JapaneseAnalyzer/voicevox/audio_query")
    def post_voicevox_audio_query(request: AudioQueryRequest) -> Response:
        """入力テキストと話者IDからVoiceVoxQueryを返し、解析条件を応答ヘッダーへ付ける。"""
        started_at = monotonic()
        base_fields: dict[str, object] = {
            "event": "audio_query_request",
            "style_id": request.style_id,
            "text_length": len(request.text),
        }
        try:
            result = analyzer.analyze(text=request.text, style_id=request.style_id)
        except AnalyzerNotReadyError:
            logger.warning(
                {
                    **base_fields,
                    "outcome": "failed",
                    "reason": "analyzer_not_ready",
                    "http_status": 503,
                    "duration_ms": _duration_ms(started_at),
                }
            )
            return _error_json(
                status_code=503,
                error_code="analyzer_not_ready",
                message="Japanese analyzer is not ready.",
            )
        except AnalyzerUnavailableError:
            logger.warning(
                {
                    **base_fields,
                    "outcome": "failed",
                    "reason": "analyzer_unavailable",
                    "http_status": 503,
                    "duration_ms": _duration_ms(started_at),
                }
            )
            return _error_json(
                status_code=503,
                error_code="analyzer_unavailable",
                message="Japanese analyzer is unavailable.",
            )
        except VoiceVoxTimeoutError as error:
            logger.error(
                {
                    **base_fields,
                    "peer": "voicevox",
                    "outcome": "failed",
                    "reason": "timeout",
                    "timeout_phase": error.timeout_phase,
                    "http_status": 504,
                    "duration_ms": _duration_ms(started_at),
                }
            )
            return _error_json(
                status_code=504,
                error_code="upstream_timeout",
                message="VOICEVOX request timed out.",
            )
        except VoiceVoxProtocolError as error:
            # 上流VOICEVOXが503を返しても解析サービス自身の未準備(503)とは区別し、502へ変換する。
            logger.error(
                {
                    **base_fields,
                    "peer": "voicevox",
                    "outcome": "failed",
                    "reason": "http_failure",
                    "upstream_status": error.status_code,
                    "http_status": 502,
                    "duration_ms": _duration_ms(started_at),
                }
            )
            return _error_json(
                status_code=502,
                error_code="upstream_error",
                message="VOICEVOX request failed.",
            )
        except VoiceVoxInvalidResponseError:
            logger.error(
                {
                    **base_fields,
                    "peer": "voicevox",
                    "outcome": "failed",
                    "reason": "invalid_data",
                    "http_status": 502,
                    "duration_ms": _duration_ms(started_at),
                }
            )
            return _error_json(
                status_code=502,
                error_code="upstream_invalid_response",
                message="VOICEVOX returned an invalid response.",
            )
        except VoiceVoxEndpointUnavailableError:
            logger.error(
                {
                    **base_fields,
                    "peer": "voicevox",
                    "outcome": "failed",
                    "reason": "upstream_unavailable",
                    "http_status": 502,
                    "duration_ms": _duration_ms(started_at),
                }
            )
            return _error_json(
                status_code=502,
                error_code="upstream_unavailable",
                message="VOICEVOX is unavailable.",
            )
        except VoiceVoxConnectionError:
            logger.error(
                {
                    **base_fields,
                    "peer": "voicevox",
                    "outcome": "failed",
                    "reason": "connection_failed",
                    "http_status": 502,
                    "duration_ms": _duration_ms(started_at),
                }
            )
            return _error_json(
                status_code=502,
                error_code="upstream_unavailable",
                message="VOICEVOX is unavailable.",
            )

        logger.info(
            {
                **base_fields,
                "outcome": "success",
                "analyzer_mode": result.analyzer_mode,
                "analyzer_version": result.analyzer_version,
                "fallback": result.fallback,
                "dictionary_applied_count": result.dictionary_applied_count,
                "normalization_applied_count": result.normalization_applied_count,
                "http_status": 200,
                "duration_ms": _duration_ms(started_at),
            }
        )
        return Response(
            content=result.query.model_dump_json(),
            status_code=200,
            media_type="application/json",
            headers={
                HEADER_ANALYZER_MODE: result.analyzer_mode,
                HEADER_ANALYZER_VERSION: result.analyzer_version,
                HEADER_ANALYZER_FALLBACK: "true" if result.fallback else "false",
            },
        )

    return app
