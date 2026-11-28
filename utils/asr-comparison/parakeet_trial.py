"""DeNA版Parakeetの配布重みを照合し、GPU上のTDTで累積PCMを復号する。"""

import hashlib
from collections.abc import Callable
from importlib.metadata import version
from pathlib import Path

import numpy as np

MODEL = "dena-ai/parakeet-tdt_ctc-0.6b-ja-dialogue"
REVISION = "839ce2508439c6865394a18f0e0899eec925fe3d"
SHA256 = "66a2c8fc6781e9a4564097b83056a6516bfb951af7f7f198c4399b6c737fe635"


def load_parakeet(
    asset: Path,
) -> tuple[Callable[[], Callable[[bytes, bool], str]], dict]:
    """同じ名前の基盤モデルやCTC復号を混ぜないよう、復元前後で実体を検査する。"""
    import torch
    from nemo.collections.asr.models import EncDecHybridRNNTCTCBPEModel

    with asset.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != SHA256:
            raise ValueError("DeNA版の配布重みとハッシュが異なる")
    model = EncDecHybridRNNTCTCBPEModel.restore_from(
        str(asset), map_location=torch.device("cuda:0")
    ).eval()
    param = next(model.parameters())
    if (
        param.device.type != "cuda"
        or model.cur_decoder != "rnnt"
        or not model.decoding.durations
    ):
        raise ValueError("ParakeetのGPU上のTDT復号を確認できない")

    def new_decoder() -> Callable[[bytes, bool], str]:
        pcm = bytearray()

        def decode(chunk: bytes, _final: bool) -> str:
            pcm.extend(chunk)
            audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
            (result,) = model.transcribe(
                [audio], batch_size=1, num_workers=0, verbose=False
            )
            text = result if isinstance(result, str) else getattr(result, "text", None)
            if not isinstance(text, str):
                raise TypeError("Parakeetの転写が文字列ではない")
            return text

        return decode

    return new_decoder, {
        "model": MODEL,
        "revision": REVISION,
        "sha256": SHA256,
        "dtype": str(param.dtype),
        "gpu_device": str(param.device),
        "decoder": "TDT",
        "strategy": model.decoding.cfg.strategy,
        "dictionary": False,
        "torch": torch.__version__,
        "nemo": version("nemo-toolkit"),
        "threads_intra_inter": [
            torch.get_num_threads(),
            torch.get_num_interop_threads(),
        ],
    }
