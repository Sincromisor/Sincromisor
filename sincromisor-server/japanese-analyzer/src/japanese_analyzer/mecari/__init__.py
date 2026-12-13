"""Mecariモデルの取得・検証、常駐ワーカー実行、解析結果モデルを提供する。"""

from importlib import import_module
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .assets import (
        MECARI_MODEL_ARCHIVE_NAME,
        MECARI_MODEL_ARCHIVE_SHA256,
        MECARI_MODEL_BIN_SHA256,
        MECARI_MODEL_FILENAME,
        MECARI_MODEL_RELEASE,
        MECARI_REPOSITORY,
        MECARI_SOURCE_COMMIT,
        prepare_model,
        sha256_file,
        verify_model_file,
    )
    from .models import (
        MecariAnalysisResult,
        MecariPronKind,
        MecariPronPart,
        MecariSilenceLevel,
        MecariToken,
    )
    from .runtime import (
        DEFAULT_MAX_INPUT_UTF8_BYTES,
        DEFAULT_MAX_LATIN_RUN_CHARS,
        DEFAULT_MAX_RESPONSE_BYTES,
        DEFAULT_REQUEST_TIMEOUT_SECONDS,
        DEFAULT_STARTUP_TIMEOUT_SECONDS,
        MecariError,
        MecariModelLoadError,
        MecariRuntime,
        MecariRuntimeConfig,
        MecariUnanalyzableError,
        MecariWorkerError,
    )

# `python -m japanese_analyzer.mecari.assets` 等の直接実行時に runpy の重複インポート警告を
# 出さないよう、公開シンボルは遅延解決する。
_EXPORTS: dict[str, tuple[str, str]] = {
    "MECARI_MODEL_ARCHIVE_NAME": (".assets", "MECARI_MODEL_ARCHIVE_NAME"),
    "MECARI_MODEL_ARCHIVE_SHA256": (".assets", "MECARI_MODEL_ARCHIVE_SHA256"),
    "MECARI_MODEL_BIN_SHA256": (".assets", "MECARI_MODEL_BIN_SHA256"),
    "MECARI_MODEL_FILENAME": (".assets", "MECARI_MODEL_FILENAME"),
    "MECARI_MODEL_RELEASE": (".assets", "MECARI_MODEL_RELEASE"),
    "MECARI_REPOSITORY": (".assets", "MECARI_REPOSITORY"),
    "MECARI_SOURCE_COMMIT": (".assets", "MECARI_SOURCE_COMMIT"),
    "prepare_model": (".assets", "prepare_model"),
    "sha256_file": (".assets", "sha256_file"),
    "verify_model_file": (".assets", "verify_model_file"),
    "MecariAnalysisResult": (".models", "MecariAnalysisResult"),
    "MecariPronKind": (".models", "MecariPronKind"),
    "MecariPronPart": (".models", "MecariPronPart"),
    "MecariSilenceLevel": (".models", "MecariSilenceLevel"),
    "MecariToken": (".models", "MecariToken"),
    "DEFAULT_MAX_INPUT_UTF8_BYTES": (".runtime", "DEFAULT_MAX_INPUT_UTF8_BYTES"),
    "DEFAULT_MAX_LATIN_RUN_CHARS": (".runtime", "DEFAULT_MAX_LATIN_RUN_CHARS"),
    "DEFAULT_MAX_RESPONSE_BYTES": (".runtime", "DEFAULT_MAX_RESPONSE_BYTES"),
    "DEFAULT_REQUEST_TIMEOUT_SECONDS": (".runtime", "DEFAULT_REQUEST_TIMEOUT_SECONDS"),
    "DEFAULT_STARTUP_TIMEOUT_SECONDS": (".runtime", "DEFAULT_STARTUP_TIMEOUT_SECONDS"),
    "MecariError": (".runtime", "MecariError"),
    "MecariModelLoadError": (".runtime", "MecariModelLoadError"),
    "MecariRuntime": (".runtime", "MecariRuntime"),
    "MecariRuntimeConfig": (".runtime", "MecariRuntimeConfig"),
    "MecariUnanalyzableError": (".runtime", "MecariUnanalyzableError"),
    "MecariWorkerError": (".runtime", "MecariWorkerError"),
}

__all__ = [
    "DEFAULT_MAX_INPUT_UTF8_BYTES",
    "DEFAULT_MAX_LATIN_RUN_CHARS",
    "DEFAULT_MAX_RESPONSE_BYTES",
    "DEFAULT_REQUEST_TIMEOUT_SECONDS",
    "DEFAULT_STARTUP_TIMEOUT_SECONDS",
    "MECARI_MODEL_ARCHIVE_NAME",
    "MECARI_MODEL_ARCHIVE_SHA256",
    "MECARI_MODEL_BIN_SHA256",
    "MECARI_MODEL_FILENAME",
    "MECARI_MODEL_RELEASE",
    "MECARI_REPOSITORY",
    "MECARI_SOURCE_COMMIT",
    "MecariAnalysisResult",
    "MecariError",
    "MecariModelLoadError",
    "MecariPronKind",
    "MecariPronPart",
    "MecariRuntime",
    "MecariRuntimeConfig",
    "MecariSilenceLevel",
    "MecariToken",
    "MecariUnanalyzableError",
    "MecariWorkerError",
    "prepare_model",
    "sha256_file",
    "verify_model_file",
]


def __getattr__(name: str) -> object:
    target = _EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module_name, attr_name = target
    module = import_module(module_name, __name__)
    value = getattr(module, attr_name)
    globals()[name] = value
    return value
