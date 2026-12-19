"""流式 token 协议的最小子集：仅保留推理侧需要的两个函数。

完整的训练数据管线（采样计划、流式同传数据集等）不在本仓库范围内，
依赖本仓库未包含的训练专用模块。推理只需要给 tokenizer 注册流式 token、并取出
其 id，这里只保留这两个函数。
"""
from typing import List

from model.base_model import resolve_stream_token_ids, stream_special_tokens


def register_stream_tokens(tokenizer, capacity: int) -> None:
    """流式同传模型的 tokenizer：等价于源 `build_qwen_tokenizer(add_stream_tokens=True, embedding_capacity=151936)`。

    早期离线阶段（及其导出目录）的 tokenizer 只注册了 `<|audio_pad|>`；源训练管线在原始 Qwen3 上一次性追加
    `[<|audio_pad|>] + stream_special_tokens()`。这里在已含 audio_pad 的 tokenizer 后按同一顺序
    追加其余 token，得到的 id 与源一致（`<|wait|>` = audio_pad + 1 ...），由调用方的断言兜底。
    """
    vocab = tokenizer.get_vocab()
    new = [t for t in stream_special_tokens() if t not in vocab]
    if new:
        free = capacity - len(tokenizer)
        if len(new) > free:
            raise ValueError(f'新增 {len(new)} 个流式 token 超出 embedding 空位 {free} 个')
        # Transformers 5 renamed the second parameter and still accepts the legacy key.
        tokenizer.add_special_tokens({'additional_special_tokens': new}, False)
    audio_id = tokenizer.convert_tokens_to_ids('<|audio_pad|>')
    for offset, tok in enumerate(stream_special_tokens(), start=1):
        got = tokenizer.encode(tok, add_special_tokens=False)
        if got != [audio_id + offset]:
            raise RuntimeError(f'{tok} -> {got}，预期单 token {audio_id + offset}（与源 build_qwen_tokenizer 顺序不一致）')


def streaming_token_ids(tokenizer) -> List[int]:
    """流式同传模型真正使用且要学习的四个 Thinker 词表行，顺序是 adapter checkpoint 契约（源 active_stream_token_ids）。"""
    ids = resolve_stream_token_ids(tokenizer)
    names = ('wait_token_id', 'write_token_id', 'chunk_token_id', 'src_end_token_id')
    missing = [n for n in names if ids.get(n) is None]
    if missing:
        raise RuntimeError(f'tokenizer 缺少流式 token {missing}（需先 register_stream_tokens）')
    return [int(ids[n]) for n in names]
