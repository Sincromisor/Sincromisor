"""安全地加载模型目录里的 HyperPyYAML（Fun-CosyVoice3 的 `cosyvoice3.yaml`）。

`speech_decoder/` 目录来自 Hugging Face / 离线权重包，属于不可信输入，而 HyperPyYAML 的
`!new:` / `!name:` / `!apply:` 会 import 并实例化或调用任意 Python 对象。这里**不使用**
`hyperpyyaml.load_hyperpyyaml`，因为它无法被安全地配置：

* 它把文本交给 ruamel 的非安全 loader（带 `!!python/*` 构造器）；
* 它注册隐式的 `!tuple` 解析器，`(...)` 标量会被 PyYAML 的 `yaml.Loader` 二次解析——
  `(!!python/object/apply:os.system [...])` 就是这样绕过“只看标签”的文本检查的。

因此这里自己完成同样的三步，每一步只接受白名单内的写法：

1. `check_hyperpyyaml`：用 PyYAML 事件流**只解析不构造**地检查标签与目标；
2. 引用解析（`hyperpyyaml.resolve_references`，它自己只做 load/dump，不构造对象）之前，先要求
   带运算符的 `!ref` 只对有界的数值做运算（见 `_check_arithmetic_refs`）；解析之后，对解析出来的
   文本先限长、再做一次同样的检查；
3. 用 `ruamel.yaml.SafeLoader` 的子类构造对象：没有 `!!python/*` 构造器、没有 `!tuple`，
   只注册 `!new` / `!name` / `!apply` 三个构造器，且每个构造器在定位目标前再校验一次。

允许的范围依据 Fun-CosyVoice3 官方 `cosyvoice3.yaml` 实际用到的写法：

* `!new:` / `!name:` 的目标必须**精确等于** `_NEW_TARGETS` / `_NAME_TARGETS` 里列出的某一个
  字符串——这两个集合是从官方 yaml 里实际出现过的目标逐条摘录的，不做任何前缀匹配。
  （历史教训：曾经用 `target.startswith(('cosyvoice.', 'matcha.'))` 做前缀校验，攻击者在
  字符串末尾继续拼接 `.logging.FileHandler` / `.os.system` 等 `vendored` 模块里 `import`
  进来的标准库属性，`hyperpyyaml` 的构造器用 `pydoc.locate` 解析该字符串时会在最长可导入前缀
  （即 `cosyvoice.flow.flow` 这个真实模块）截停，剩余部分用 `getattr` 逐级取出
  `logging.FileHandler`，于是字符串前缀校验通过、实际解析出的却是标准库对象。换成精确集合后，
  这类拼接出来的字符串根本不在集合里，直接被拒绝，不会再进入 `pydoc.locate`。）
* `!apply:` 的目标只能是 `APPLY_TARGETS` 里设置随机种子的函数（本来就是精确集合，不受此问题影响）；
* `!ref` 只允许 `<key>` / `<key[i]>` 及其间的四则运算（官方有 `!ref <a> * <b>`）。其中**带运算符**
  的写法会被 hyperpyyaml 当作算术表达式求值：它把 `<a>` 的值原样转成文本拼进表达式，再交给
  `ast.parse`。所以这种写法只允许引用数值，并且数不能太大；被引用的值如果是一段能被解释成
  Python 表达式的字符串（`"'X' * 100000"`、`9 ** 1000000000`），就会在构造任何对象之前被求值，
  几十字节的 yaml 足以让进程分配数 GB 内存或长时间占满 CPU。不带运算符的 `!ref <a>` 只取值、
  不求值，引用字符串、对象、函数都可以（官方 yaml 里就有）；
* 顶层 `__` 开头的键只允许官方 yaml 里设置随机种子的四个 `__set_seed*`，防止把恶意节点藏在
  `__` 前缀键下——`load_hyperpyyaml_checked` 最终会把 `__` 开头的键从返回值里丢弃，但那是在
  构造完成之后，构造本身（及其副作用）已经发生，不能靠这一步兜底。

遇到不认识的写法一律拒绝（fail closed）。官方 yaml 变更导致误拒时，报错会写明被拒的标签、目标
或顶层键，届时需要把新增的目标显式加入下面对应的集合。
"""
import io
import re

import ruamel.yaml
import yaml
from hyperpyyaml import resolve_references
from hyperpyyaml.core import _apply_function, _construct_name, _construct_object  # noqa: F401

# hyperpyyaml 固定为 1.2.3，上面三个构造器是它 `core` 模块的内部实现；这里只借用它们“按节点参数
# 调用目标”的逻辑，目标是否允许由本模块决定。


class UnsafeHyperPyYAMLError(ValueError):
    """yaml 用到了白名单之外的标签、目标或写法。"""


# PyYAML 对显式 / 隐式标准类型给出的完整标签；其余（timestamp、binary、python/* …）不需要。
_STANDARD_TAGS = frozenset(f'tag:yaml.org,2002:{name}'
                           for name in ('str', 'int', 'float', 'bool', 'null', 'seq', 'map'))

# 下面两个集合是从 Fun-CosyVoice3 官方 cosyvoice3.yaml（见 tests/fixtures/cosyvoice3.yaml）里
# 实际出现过的 !new: / !name: 目标逐条摘录的精确字符串，不是前缀。新增目标必须显式加进来。
_NEW_TARGETS = frozenset((
    'cosyvoice.flow.DiT.dit.DiT',
    'cosyvoice.flow.flow.CausalMaskedDiffWithDiT',
    'cosyvoice.flow.flow_matching.CausalConditionalCFM',
    'cosyvoice.hifigan.discriminator.MultiResSpecDiscriminator',
    'cosyvoice.hifigan.discriminator.MultipleDiscriminator',
    'cosyvoice.hifigan.f0_predictor.CausalConvRNNF0Predictor',
    'cosyvoice.hifigan.generator.CausalHiFTGenerator',
    'cosyvoice.hifigan.hifigan.HiFiGan',
    'cosyvoice.llm.llm.CosyVoice3LM',
    'cosyvoice.llm.llm.Qwen2Encoder',
    'cosyvoice.transformer.upsample_encoder.PreLookaheadLayer',
    'matcha.hifigan.models.MultiPeriodDiscriminator',
    'omegaconf.DictConfig',
))
_NAME_TARGETS = frozenset((
    'cosyvoice.dataset.processor.batch',
    'cosyvoice.dataset.processor.compute_f0',
    'cosyvoice.dataset.processor.compute_fbank',
    'cosyvoice.dataset.processor.filter',
    'cosyvoice.dataset.processor.padding',
    'cosyvoice.dataset.processor.parquet_opener',
    'cosyvoice.dataset.processor.parse_embedding',
    'cosyvoice.dataset.processor.resample',
    'cosyvoice.dataset.processor.shuffle',
    'cosyvoice.dataset.processor.sort',
    'cosyvoice.dataset.processor.tokenize',
    'cosyvoice.dataset.processor.truncate',
    'cosyvoice.tokenizer.tokenizer.get_qwen_tokenizer',
    'cosyvoice.utils.common.ras_sampling',
    'matcha.utils.audio.mel_spectrogram',
))
APPLY_TARGETS = frozenset(('random.seed', 'numpy.random.seed', 'torch.manual_seed',
                           'torch.cuda.manual_seed_all'))
_TARGETS_BY_KIND = {'!new': _NEW_TARGETS, '!name': _NAME_TARGETS, '!apply': APPLY_TARGETS}
_KEY = r'<[A-Za-z0-9_]+(?:\[\d+\])?>'
_NUM = r'\d+(?:\.\d+)?'
_REF_RE = re.compile(rf'^\s*{_KEY}(?:\s*[-+*/%]\s*(?:{_KEY}|{_NUM}))*\s*$')
# hyperpyyaml 的隐式 !tuple 语法。安全 loader 不支持它（官方 yaml 也不使用），一律拒绝。
_TUPLE_RE = re.compile(r'^\(.*\)$', re.S)
# 官方 yaml 里设置随机种子的四个顶层键；其余 `__` 开头的顶层键一律拒绝，不让恶意节点靠“反正会被
# 过滤掉”藏进 __ 前缀键——构造的副作用在过滤之前就已经发生，过滤救不了。
_ALLOWED_DUNDER_KEYS = frozenset(('__set_seed1', '__set_seed2', '__set_seed3', '__set_seed4'))

# 带运算符的 `!ref` 在引用解析时会被求值（见模块说明），因此给参与运算的量和运算次数设上限：
# 官方 yaml 里只有 `!ref <chunk_size> * <token_mel_ratio>` 一处，操作数最大的是 `sample_rate`=24000。
_MAX_REF_OPERAND = 10 ** 6   # 被引用的数值与表达式里的数字字面量的绝对值上限
_MAX_REF_OPS = 4             # 单个 `!ref` 里的运算符个数上限
# 解析后的文本长度上限。约束生效后带运算符的 `!ref` 只能把有界的数算成有界的数，解析后的文本
# 与原文相差无几；overrides 重新 dump 时字符串可能被重新加引号，所以留出余量。超出的按异常膨胀拒绝。
_MAX_RESOLVED_RATIO = 8
_MAX_RESOLVED_SLACK = 64 << 10
_REF_TOKEN_RE = re.compile(rf'{_KEY}|{_NUM}|[-+*/%]')
_KEY_PART_RE = re.compile(r'<([A-Za-z0-9_]+)(?:\[(\d+)\])?>')
_INT_TAG, _FLOAT_TAG = 'tag:yaml.org,2002:int', 'tag:yaml.org,2002:float'


def _check_target(kind, target):
    if target not in _TARGETS_BY_KIND[kind]:
        raise UnsafeHyperPyYAMLError(
            f'{kind}:{target} 不在允许范围内（只允许 {sorted(_TARGETS_BY_KIND[kind])}）')


def _check_scalar(value, source):
    if not isinstance(value, str):
        return
    if _TUPLE_RE.match(value):
        raise UnsafeHyperPyYAMLError(f'{source}: 不支持元组写法 !tuple: {value!r}')
    if '<' in value or '>' in value:
        raise UnsafeHyperPyYAMLError(f'{source}: 普通标量里不允许出现 <...> 引用写法: {value!r}')


def _compose(text, source):
    try:
        return yaml.compose(text)
    except yaml.YAMLError as exc:
        raise UnsafeHyperPyYAMLError(f'{source} 不是合法的 YAML: {exc}') from exc


def _check_top_level_keys(root, source):
    """拒绝 `__` 开头、但不属于官方四个 `__set_seed*` 的顶层键。

    `load_hyperpyyaml_checked` 最后会丢弃所有 `__` 开头的键，但那发生在构造完成之后——
    攻击者不需要这个键出现在返回值里，只需要它在构造阶段被实例化一次、产生副作用即可。
    """
    if root is None:
        return
    if not isinstance(root, yaml.MappingNode):
        raise UnsafeHyperPyYAMLError(f'{source}: 顶层必须是一个 mapping')
    for key_node, _ in root.value:
        key = key_node.value
        if isinstance(key, str) and key.startswith('__') and key not in _ALLOWED_DUNDER_KEYS:
            raise UnsafeHyperPyYAMLError(
                f'{source}: 不允许的顶层键 {key!r}'
                f'（__ 开头的顶层键只允许 {sorted(_ALLOWED_DUNDER_KEYS)}）')


def _lookup_ref(root, name, index):
    """按 hyperpyyaml `deref` 的语义取 `<name>` / `<name[i]>` 对应的节点；同名键取最后一个，与加载器一致。"""
    for key_node, value_node in reversed(root.value):
        if key_node.value != name:
            continue
        if index is None:
            return value_node
        if not isinstance(value_node, yaml.SequenceNode) or index >= len(value_node.value):
            return None
        return value_node.value[index]
    return None


def _number(node):
    """节点是 int / float 标量时返回数值，其余（字符串、布尔、null、容器、.inf / .nan）返回 None。"""
    if not isinstance(node, yaml.ScalarNode):
        return None
    try:
        if node.tag == _INT_TAG:
            return int(node.value)
        if node.tag == _FLOAT_TAG:
            return float(node.value)
    except ValueError:
        pass
    return None


def _describe(node):
    if node is None:
        return '缺失'
    if isinstance(node, yaml.ScalarNode):
        return f'{node.tag.rsplit(":", 1)[-1]} {node.value!r}'[:120]
    return f'{type(node).__name__}'


def _check_arithmetic_refs(root, source):
    """带运算符的 `!ref`（如 `!ref <a> * <b>`）只允许对有界的数值做运算。

    hyperpyyaml 解析引用时，会把 `<a>` 的值转成文本拼进表达式，再用 `ast.parse` 求值。被引用的值
    若是可执行的 Python 表达式文本（`"'X' * 100000"`、`9 ** 1000000000`），或数值本身极大、运算符
    极多，都会在构造任何对象之前把内存或 CPU 耗尽（CWE-400）。这里在调用解析器**之前**按原文拒绝：
    参与运算的数（被引用的值与字面量）必须是数值且绝对值不超过 `_MAX_REF_OPERAND`，运算符不超过
    `_MAX_REF_OPS`。不带运算符的 `!ref <a>` 只取值不求值，不受影响。
    """
    if root is None:
        return

    def check_ref(ref):
        if not _REF_RE.match(ref):
            return  # 写法本身不合规范：由标签检查按原逻辑拒绝，这里不做拆分
        parts = _REF_TOKEN_RE.findall(ref)
        operands, operators = parts[0::2], parts[1::2]
        if not operators:
            return
        if len(operators) > _MAX_REF_OPS:
            raise UnsafeHyperPyYAMLError(f'{source}: !ref {ref!r} 的运算符过多（最多 {_MAX_REF_OPS} 个）')
        for operand in operands:
            if operand.startswith('<'):
                match = _KEY_PART_RE.fullmatch(operand)
                node = _lookup_ref(root, match.group(1), int(match.group(2)) if match.group(2) else None)
                value = _number(node)
                if value is None:
                    raise UnsafeHyperPyYAMLError(
                        f'{source}: !ref {ref!r} 带运算符，被引用的 {operand} 必须是数值'
                        f'（实际为 {_describe(node)}）')
            else:
                value = float(operand)
            if abs(value) > _MAX_REF_OPERAND:
                raise UnsafeHyperPyYAMLError(
                    f'{source}: !ref {ref!r} 的操作数 {operand} 超出 ±{_MAX_REF_OPERAND}')

    def visit(node):
        if isinstance(node, yaml.MappingNode):
            for _, child in node.value:
                visit(child)
        elif isinstance(node, yaml.SequenceNode):
            for child in node.value:
                visit(child)
        elif isinstance(node, yaml.ScalarNode) and node.tag == '!ref':
            check_ref(node.value)

    visit(root)


def check_hyperpyyaml(text, source='<yaml>'):
    """yaml 文本只含白名单内的标签、目标与写法时返回 None，否则抛 `UnsafeHyperPyYAMLError`。"""
    try:
        events = list(yaml.parse(text))
    except yaml.YAMLError as exc:
        raise UnsafeHyperPyYAMLError(f'{source} 不是合法的 YAML: {exc}') from exc
    root = _compose(text, source)
    _check_top_level_keys(root, source)
    _check_arithmetic_refs(root, source)
    for event in events:
        tag = getattr(event, 'tag', None)
        if tag is None:
            _check_scalar(getattr(event, 'value', None), source)
            continue
        if tag in _STANDARD_TAGS:
            continue
        kind, sep, target = tag.partition(':')
        if kind == '!ref' and not sep:
            value = getattr(event, 'value', '')
            if not isinstance(value, str) or not _REF_RE.match(value):
                raise UnsafeHyperPyYAMLError(f'{source}: !ref 的写法不被允许: {value!r}')
        elif kind in ('!new', '!name', '!apply') and sep:
            _check_target(kind, target)
        else:
            raise UnsafeHyperPyYAMLError(f'{source}: 不允许的标签 {tag!r}')


def _guarded(constructor, kind):
    def build(loader, target, node):
        _check_target(kind, target)
        return constructor(loader, target, node)
    return build


class _SafeHyperLoader(ruamel.yaml.SafeLoader):
    """ruamel 的安全 loader 加上三个白名单构造器。没有 `!!python/*`，也没有隐式 `!tuple`。"""


_SafeHyperLoader.add_multi_constructor('!new:', _guarded(_construct_object, '!new'))
_SafeHyperLoader.add_multi_constructor('!name:', _guarded(_construct_name, '!name'))
_SafeHyperLoader.add_multi_constructor('!apply:', _guarded(_apply_function, '!apply'))


def load_hyperpyyaml_checked(text, overrides=None, source='<yaml>'):
    """`hyperpyyaml.load_hyperpyyaml(text, overrides)` 的安全替代：返回去掉 `__` 开头键后的配置字典。"""
    check_hyperpyyaml(text, source)
    try:
        resolved = resolve_references(io.StringIO(text), overrides, overrides_must_match=False).getvalue()
    except ArithmeticError as exc:  # 如除零：解析阶段的算术错误一律按不安全写法拒绝
        raise UnsafeHyperPyYAMLError(f'{source}: !ref 算术运算失败: {exc}') from exc
    # 带运算符的 !ref 已被约束为有界数值的运算，解析后的文本本应与原文相差无几；
    # 超出上限说明出现了没预料到的膨胀，在再次解析它之前拒绝。
    if len(resolved) > _MAX_RESOLVED_RATIO * len(text) + _MAX_RESOLVED_SLACK:
        raise UnsafeHyperPyYAMLError(
            f'{source}: 引用解析后的文本异常膨胀（{len(resolved)} > '
            f'{_MAX_RESOLVED_RATIO * len(text) + _MAX_RESOLVED_SLACK} 字符）')
    check_hyperpyyaml(resolved, f'{source}（引用解析后）')
    configs = _SafeHyperLoader(io.StringIO(resolved)).get_single_data()
    return {k: v for k, v in configs.items() if not k.startswith('__')}
