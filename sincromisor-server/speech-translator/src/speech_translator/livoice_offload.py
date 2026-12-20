"""LIVoice モデルの CUDA キャッシュ破棄と CPU 退避・GPU 復帰のライフサイクル補助。

重みを CPU へ退避する前後で CUDA Graph・静的 KV キャッシュ・外付け CosyVoice 声码器を
一貫して管理し、途中失敗時も残存 GPU テンソルを回収可能な状態（"partial"）へ遷移させる。
"""

import gc
import logging
from collections.abc import Callable
from time import perf_counter
from traceback import clear_frames
from typing import Literal, Protocol

from .models.process_argument import QuantizationMode

type DeviceState = Literal["cuda", "cpu", "partial"]

LOGGER = logging.getLogger("sincro.SpeechTranslator")


class _CudaRuntime(Protocol):
    def synchronize(self, device: str) -> object: ...
    def empty_cache(self) -> object: ...


class _TorchModule(Protocol):
    @property
    def cuda(self) -> _CudaRuntime: ...


class _MovableModel(Protocol):
    def to(self, device: str) -> object: ...


def clear_cuda_graph_caches(model: object) -> list[str]:
    """LIVoice モデルが属性へキャッシュした CUDA Graph と静的 KV 領域を破棄する。

    重みを CPU へ移すと既録 CUDA Graph の参照する GPU アドレスが無効化され、
    復帰後に古いアドレスを再生して無音・空出力になるため、退避前に必ず破棄する。
    """
    removed: list[str] = []
    model_dict = getattr(model, "__dict__", None)
    if isinstance(model_dict, dict):
        for key in [k for k in list(model_dict) if k.startswith("_thinker_static")]:
            model_dict.pop(key, None)
            removed.append(f"model.{key}")
    talker = getattr(model, "talker", None)
    talker_dict = getattr(talker, "__dict__", None)
    if isinstance(talker_dict, dict):
        for key in ("_decode_graphs", "_trial_second_graph"):
            if key in talker_dict:
                talker_dict.pop(key, None)
                removed.append(f"talker.{key}")
    return removed


def move_speech_decoder(model: object, device: str) -> None:
    """`object.__setattr__` で外付けされた CosyVoice 声码器（flow / HiFT）を移動する。"""
    decoder = getattr(model, "speech_decoder", None)
    if decoder is None:
        return
    for part in decoder:
        move = getattr(part, "to", None)
        if callable(move):
            move(device)


def sync_and_clear_cuda(torch_mod: _TorchModule, device: str) -> None:
    """CUDA 同期後に GC とキャッシュ回収を実行する。"""
    torch_mod.cuda.synchronize(device)
    gc.collect()
    torch_mod.cuda.empty_cache()


def _build_offload_event(
    action: Literal["offload_to_cpu", "restore_to_cuda"],
    quantization: QuantizationMode,
    started: float,
    outcome: Literal["success", "failed"],
) -> dict[str, str | float]:
    """CPU 退避・GPU 復帰の所要時間と結果を記録する構造化ログペイロードを作る。"""
    return {
        "event": "translator_model_offload",
        "action": action,
        "quantization": quantization,
        "duration_ms": (perf_counter() - started) * 1000,
        "outcome": outcome,
    }


def rollback_to_cpu_best_effort(
    model: _MovableModel, torch_mod: _TorchModule, device: str
) -> bool:
    """CUDA 復帰失敗時に本体と声码器を個別に CPU へ戻し CUDA キャッシュを回収する。"""
    all_ok = True
    clear_cuda_graph_caches(model)
    try:
        model.to("cpu")
    except Exception:
        all_ok = False
        LOGGER.warning(
            "Failed to roll back LIVoice model to CPU after CUDA restore failure.",
            exc_info=True,
        )
    decoder = getattr(model, "speech_decoder", None)
    if decoder is not None:
        for index, part in enumerate(decoder):
            try:
                move = getattr(part, "to", None)
                if callable(move):
                    move("cpu")
            except Exception:
                all_ok = False
                LOGGER.warning(
                    "Failed to roll back speech_decoder[%d] to CPU after CUDA restore failure.",
                    index,
                    exc_info=True,
                )
    try:
        sync_and_clear_cuda(torch_mod, device)
    except Exception:
        LOGGER.warning(
            "Failed to clear CUDA cache after translator restore rollback.",
            exc_info=True,
        )
    return all_ok


def offload_model_to_cpu(
    model: _MovableModel,
    torch_mod: _TorchModule,
    device: str,
    quantization: QuantizationMode,
) -> None:
    """本体重みと声码器を CPU へ移し、完了または失敗にかかわらず CUDA キャッシュを回収する。"""
    started = perf_counter()
    try:
        clear_cuda_graph_caches(model)
        model.to("cpu")
        move_speech_decoder(model, "cpu")
    except BaseException as error:
        clear_frames(error.__traceback__)
        LOGGER.warning(
            _build_offload_event("offload_to_cpu", quantization, started, "failed"),
            exc_info=True,
        )
        raise
    finally:
        try:
            sync_and_clear_cuda(torch_mod, device)
        except Exception:
            LOGGER.warning(
                "Failed to clear CUDA cache after translator CPU offload.",
                exc_info=True,
            )
    LOGGER.info(
        _build_offload_event("offload_to_cpu", quantization, started, "success")
    )


def restore_model_to_cuda(
    model: _MovableModel,
    torch_mod: _TorchModule,
    device: str,
    quantization: QuantizationMode,
    *,
    on_rollback_state: Callable[[DeviceState], None],
) -> None:
    """本体重みと声码器を CUDA へ復帰する。失敗時はロールバック後の状態を通知してから再送出する。"""
    started = perf_counter()
    try:
        clear_cuda_graph_caches(model)
        model.to(device)
        move_speech_decoder(model, device)
        torch_mod.cuda.synchronize(device)
    except BaseException as error:
        clear_frames(error.__traceback__)
        rolled_back = rollback_to_cpu_best_effort(model, torch_mod, device)
        on_rollback_state("cpu" if rolled_back else "partial")
        LOGGER.warning(
            _build_offload_event("restore_to_cuda", quantization, started, "failed"),
            exc_info=True,
        )
        raise
    LOGGER.info(
        _build_offload_event("restore_to_cuda", quantization, started, "success")
    )
