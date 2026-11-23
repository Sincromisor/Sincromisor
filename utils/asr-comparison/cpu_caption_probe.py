"""固定版Kodamaへ比較用の差分PCMを実時間で供給し、字幕の変化をJSON行で出力する。"""

import argparse
import hashlib
import json
from collections.abc import Callable
from pathlib import Path

import numpy as np
import onnxruntime as ort
from stream_replay import updates
from tokenizers import Tokenizer


class CaptionModel:
    """CPU推論セッションだけを共有し、発話の音声と復号キャッシュは共有しない。"""

    def __init__(self, model: Path) -> None:
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        options.inter_op_num_threads = 1

        def session(name: str) -> ort.InferenceSession:
            return ort.InferenceSession(
                str(model / "onnx" / name), options, providers=["CPUExecutionProvider"]
            )

        self.encoder = session("encoder.onnx")
        self.prefill = session("cross_kv_prefill.onnx")
        self.decoder = session("decoder_step_crosskv.int8a.onnx")
        self.tokenizer = Tokenizer.from_file(str(model / "tokenizer.json"))

    def decode(self, pcm: bytes, *, final: bool) -> str:
        """現在までの全標本を再符号化し、貪欲復号した全文を返す。"""
        # 発声直前の余白が短い素材で語頭を落とすため、入力境界の外側に静音を補う。
        pcm = bytes(16000) + pcm + (bytes(16000) if final else b"")
        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32)[None, :] / 32768
        # エンコーダーは80標本単位。終端の端数も残し、補った無音はマスクする。
        padding = ((0, 0), (0, -audio.size % 80))
        hidden, mask = self.encoder.run(
            None,
            {
                "input_values": np.pad(audio, padding),
                "attention_mask": np.pad(np.ones(audio.shape, dtype=np.int64), padding),
            },
        )
        cross = self.prefill.run(None, {"encoder_hidden_states": hidden})
        feed = {
            out.name: value
            for out, value in zip(self.prefill.get_outputs(), cross, strict=True)
        }
        feed["encoder_attention_mask"] = mask
        for entry in self.decoder.get_inputs():
            if entry.name.startswith("past_self_"):
                feed[entry.name] = np.empty((1, 8, 0, 64), np.float32)
        ids: list[int] = []
        token = 1
        # 配布設定の開始・終了IDと、モデルカードの音声長に応じた生成上限を使う。
        for _ in range(max(1, int(audio.size * 6.5 / 16000))):
            feed["decoder_input_ids"] = np.array([[token]], dtype=np.int64)
            logits, *cache = self.decoder.run(None, feed)
            if not isinstance(logits, np.ndarray):
                raise TypeError("復号器の出力形式が異なる")
            token = int(np.argmax(logits[0, -1]))
            if token == 2:
                break
            ids.append(token)
            for out, value in zip(self.decoder.get_outputs()[1:], cache, strict=True):
                feed[out.name.replace("new_self_", "past_self_")] = value
        return self.tokenizer.decode(ids, skip_special_tokens=True)


def pause_boundary(pcm: bytes) -> int:
    """5秒を超えた区間で、直近の120ms以上の静音の中点をバイト位置で返す。"""
    if len(pcm) < 5 * 32000:
        return 0
    active = np.flatnonzero(
        np.abs(np.frombuffer(pcm, dtype="<i2").astype(np.int32)) >= 128
    )
    gaps = np.where((np.diff(active) >= 1920) & (active[:-1] >= 16000))[0]
    if not gaps.size:
        return 0
    i = gaps[-1]
    return int((active[i] + active[i + 1]) // 2) * 2


def caption_decoder(model: CaptionModel) -> Callable[[bytes, bool], str]:
    """発話ごとに保持済みの文字列と未確定のPCMを分けて復号する。"""
    pending = bytearray()
    prefix = ""

    def decode(chunk: bytes, final: bool) -> str:
        nonlocal prefix
        pending.extend(chunk)
        segment = bytes(pending)
        cut = pause_boundary(segment)
        if cut:
            prefix += model.decode(segment[:cut], final=True)
            del pending[:cut]
        return prefix + model.decode(segment[cut:], final=final)

    return decode


def replay(model: CaptionModel, inputs: Path, name: str) -> None:
    """500ms単位で到着する差分だけを追加し、推論中の到着分は次の要求へまとめる。"""
    source = (inputs / f"{name}.pcm").read_bytes()
    manifest = json.loads((inputs / "manifest.json").read_text())[name]
    if (
        len(source) != manifest["samples"] * 2
        or hashlib.sha256(source).hexdigest() != manifest["pcm_sha256"]
    ):
        raise ValueError("PCMと生成記録が一致しない")
    for event in updates(source, caption_decoder(model)):
        print(json.dumps({"case": name, **event}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("cases", nargs="+")
    args = parser.parse_args()
    recognizer = CaptionModel(args.model)
    for case in args.cases:
        replay(recognizer, args.inputs, case)
