"""批量推理的输出文件路径。

`--input_jsonl` 每行的 `id` 来自评测数据，可能由第三方提供，不能直接拼进文件路径：含 `../` 或
是绝对路径时，写出的 WAV 会落到 `--out_dir` 之外。这里分两步处理：

* `safe_row_id`：在读入 JSONL 时校验 id（只允许字母、数字和 `. _ -`）；
* `output_path`：构造 `<out_dir>/<id><后缀>` 并确认解析后的真实路径仍在 `out_dir` 内
  （兜底，连符号链接也算越界）。单条 `--audio` 模式的 id 取自音频文件名，只经过这一步。
"""
import os
import re

_ROW_ID_RE = re.compile(r'^[A-Za-z0-9._-]+$')


def safe_row_id(value, source: str) -> str:
    """校验 JSONL 一行的 id 并返回字符串形式；不合法时抛 ValueError。"""
    rid = str(value)
    if isinstance(value, bool) or not isinstance(value, (str, int)) \
            or not _ROW_ID_RE.match(rid) or rid in ('.', '..'):
        raise ValueError(f'{source} 的 id 不合法: {value!r}（只允许字母、数字和 . _ -，'
                         f'不能是路径，也不能为空）')
    return rid


def output_path(out_dir: str, rid: str, suffix: str = '.wav') -> str:
    """`<out_dir>/<rid><suffix>` 的真实路径；它必须直接位于 `out_dir` 内，否则抛 ValueError。"""
    root = os.path.realpath(out_dir)
    target = os.path.realpath(os.path.join(root, f'{rid}{suffix}'))
    if os.path.dirname(target) != root:
        raise ValueError(f'输出路径越界: {target} 不在 {root} 内（id={rid!r}）')
    return target
