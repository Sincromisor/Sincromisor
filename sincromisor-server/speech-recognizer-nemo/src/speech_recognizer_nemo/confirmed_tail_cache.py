"""確定時テール遅延削減のための無音判定・末尾トリミング・単一発話スナップショット。

GPU テンソルを要求間で保持せず VRAM ピークを増やさないため、再デコード用の中間表現は
文脈補強・N-best が有効な構成に限り CPU テンソルへ切り離して保持する。
"""

import hashlib
from dataclasses import dataclass
from typing import Literal

import numpy as np
import torch
from sincro_models import SpeechExtractorResult

# 16 kHz / 20 ms 窓ごとの厳格な無音判定しきい値。
# 弱い語尾や無声子音（実測で peak >= 378, rms >= 88）を誤って無音とみなさないよう保守的に設定する。
SILENCE_WINDOW_SAMPLES = 320
SILENCE_PEAK_THRESHOLD = 256
SILENCE_RMS_THRESHOLD = 64.0
# SpeechExtractor の無音上限（3,000 ms）を超える異常長の追記は安全のため再認識へ回す。
MAX_REUSE_SILENCE_SAMPLES = 16000 * 4
# 通常確定時の過剰末尾無音トリミングで残す安全マージン（300 ms）と発動下限（200 ms 以上短縮時）。
TRAILING_SILENCE_KEEP_SAMPLES = 4800
TRAILING_SILENCE_MIN_TRIM_SAMPLES = 3200
# 発話全体が無音に近い場合でも空入力にしない最小長（300 ms）。
TRAILING_SILENCE_MIN_OUTPUT_SAMPLES = 4800

type ConfirmedReuseMode = Literal["none", "reused", "reused_redecode", "trimmed"]
type CpuEncodedAudio = tuple[torch.Tensor, torch.Tensor]


@dataclass(frozen=True)
class ExecutionDiagnostics:
    """recognition_execution ログへ添える確定再利用・トリミング診断値。"""

    confirmed_reuse: ConfirmedReuseMode = "none"
    preconfirmed: bool = False
    trimmed_samples: int = 0

    def to_log_fields(self) -> dict[str, object]:
        """構造化ログへそのまま結合できる非機密フィールドだけを返す。"""
        return {
            "confirmed_reuse": self.confirmed_reuse,
            "preconfirmed": self.preconfirmed,
            "trimmed_samples": self.trimmed_samples,
        }


@dataclass(frozen=True)
class ConfirmedTailSnapshot:
    """単一接続・単一発話内で直前の GPU 認識結果を保持するスナップショット。

    `encoded_cpu` は辞書再デコードが有効なときだけ CPU テンソルとして保持し、
    GPU テンソル参照を要求またぎで一切残さない。
    """

    speech_id: int
    sample_count: int
    prefix_digest: bytes
    raw_result: tuple[tuple[str, float], ...]
    encoded_cpu: CpuEncodedAudio | None = None
    from_preconfirm: bool = False


def build_pcm_digest(pcm: np.ndarray) -> bytes:
    """累積 PCM 接頭辞の一致確認に使う軽量な BLAKE2b ダイジェストを返す。"""
    contiguous = np.ascontiguousarray(pcm, dtype=np.int16)
    return hashlib.blake2b(memoryview(contiguous).cast("B"), digest_size=16).digest()


def _window_is_silence(window: np.ndarray) -> bool:
    if window.size == 0:
        return True
    samples = window.astype(np.int32, copy=False)
    peak = int(np.max(np.abs(samples)))
    if peak > SILENCE_PEAK_THRESHOLD:
        return False
    rms = float(np.sqrt(np.mean(samples.astype(np.float64) ** 2)))
    return rms <= SILENCE_RMS_THRESHOLD


def is_silence_only(pcm: np.ndarray) -> bool:
    """20 ms 窓単位で全区間が厳格な無音しきい値以下かを判定する。"""
    total = int(pcm.size)
    if total == 0:
        return True
    for start in range(0, total, SILENCE_WINDOW_SAMPLES):
        if not _window_is_silence(pcm[start : start + SILENCE_WINDOW_SAMPLES]):
            return False
    return True


def trim_excess_trailing_silence(pcm: np.ndarray) -> tuple[np.ndarray, int]:
    """確定時のモデル入力から過剰な末尾無音だけを安全マージンを残して削る。

    先頭や発話途中の無音は変更せず、呼び出し元の配列自体も破壊しない。
    返り値はモデル入力用ビューと、削減したサンプル数（未発動時は 0）である。
    """
    total = int(pcm.size)
    if total <= TRAILING_SILENCE_MIN_OUTPUT_SAMPLES + TRAILING_SILENCE_MIN_TRIM_SAMPLES:
        return pcm, 0
    end = total
    while end > TRAILING_SILENCE_MIN_OUTPUT_SAMPLES:
        window_start = max(
            TRAILING_SILENCE_MIN_OUTPUT_SAMPLES, end - SILENCE_WINDOW_SAMPLES
        )
        if not _window_is_silence(pcm[window_start:end]):
            break
        end = window_start
    # 有音末尾の後に安全マージンを残し、十分削れる場合だけトリミングを適用する。
    target_end = min(
        total,
        max(end + TRAILING_SILENCE_KEEP_SAMPLES, TRAILING_SILENCE_MIN_OUTPUT_SAMPLES),
    )
    trimmed = total - target_end
    if trimmed < TRAILING_SILENCE_MIN_TRIM_SAMPLES:
        return pcm, 0
    return pcm[:target_end], trimmed


def can_reuse_for_confirmed(
    snapshot: ConfirmedTailSnapshot | None,
    request: SpeechExtractorResult,
) -> bool:
    """確定要求が直前の認識済み有音末尾に無音のみを付加した状態かを厳格に判定する。"""
    if snapshot is None:
        return False
    if snapshot.speech_id != request.speech_id:
        return False
    total = int(request.voice.size)
    if total < snapshot.sample_count or snapshot.sample_count <= 0:
        return False
    tail = request.voice[snapshot.sample_count :]
    if int(tail.size) > MAX_REUSE_SILENCE_SAMPLES:
        return False
    if not is_silence_only(tail):
        return False
    return (
        build_pcm_digest(request.voice[: snapshot.sample_count])
        == snapshot.prefix_digest
    )


def detach_encoded_to_cpu(
    encoded: tuple[torch.Tensor, torch.Tensor],
) -> CpuEncodedAudio:
    """エンコード出力から GPU 参照を切り離し、CPU メモリ上のコピーとして返す。"""
    return (
        encoded[0].detach().to(device="cpu", copy=True),
        encoded[1].detach().to(device="cpu", copy=True),
    )


def restore_encoded_to_device(
    encoded_cpu: CpuEncodedAudio,
    device: torch.device | None,
) -> tuple[torch.Tensor, torch.Tensor]:
    """CPU 退避したエンコード表現を、一時的な再デコード用に推論デバイスへ載せる。"""
    if device is None:
        return encoded_cpu
    return encoded_cpu[0].to(device=device), encoded_cpu[1].to(device=device)
