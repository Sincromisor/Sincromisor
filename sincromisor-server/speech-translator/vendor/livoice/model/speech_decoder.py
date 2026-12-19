"""Fun-CosyVoice3 flow + HiFT（speech token -> 24kHz 波形）随模型目录分发。

flow / HiFT 只在推理 / 评测中把 speech token 转成波形，**不参与训练、不进 state_dict**
（`SI.attach_speech_decoder` 用 object.__setattr__ 挂载）。这里只负责把
官方权重文件原样拷进模型目录的 `speech_decoder/` 子目录，使一个目录即可推理：

    <model_dir>/
      config.json / model.safetensors / tokenizer* / voxtral_processor_config.json
      speech_decoder/
        flow.pt  hift.pt  cosyvoice3.yaml  [campplus.onnx]  [speech_tokenizer_v3.onnx]  manifest.json

* 导出：`export_streaming_si.py --cosyvoice_dir <Fun-CosyVoice3-0.5B>` 调用 `bundle_speech_decoder`；
* 训练：模型注册的 `additional_saved_files` 含本目录，微调保存 checkpoint 时整目录复制，
  续训的 checkpoint 仍自带声码器；
* 推理：`resolve_speech_decoder` 按「显式参数 > 模型目录」定位。

`campplus.onnx`（CAM++ 说话人向量）和 `speech_tokenizer_v3.onnx`（源语音提示）在导出时按需打包。
yaml 里 `llm` / `get_tokenizer` 等在加载时被覆盖为 None，因此不需要 `CosyVoice-BlankEN/`。
"""
import hashlib
import json
import os
import re
import shutil
from typing import Optional, Tuple

SPEECH_DECODER_DIR = 'speech_decoder'
MANIFEST = 'manifest.json'
REQUIRED_FILES = ('flow.pt', 'hift.pt')
OPTIONAL_FILES = ('campplus.onnx', 'speech_tokenizer_v3.onnx')
YAML_CANDIDATES = ('cosyvoice3.yaml', 'cosyvoice2.yaml')
_YAML_NAME_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$')


def _check_yaml_name(name, source: str) -> str:
    """yaml 文件名只能是一个纯文件名：声码器目录是下载来的，`manifest.json` / 模型 config 里的
    名字不能带路径分隔符或 `..`（否则会被引到目录之外）。yaml 的内容另由
    `hyperpyyaml_guard` 做标签白名单。"""
    plain = isinstance(name, str) and bool(_YAML_NAME_RE.match(name)) and '..' not in name
    if not plain:
        raise ValueError(f'{source} 指定的 yaml 文件名不合法: {name!r}（只能是不含路径的 yaml 文件名）')
    return name


def find_config_yaml(cosy_dir: str, explicit: Optional[str] = None) -> str:
    """flow/HiFT 的官方 yaml 名。Fun-CosyVoice3 是 cosyvoice3.yaml；显式参数优先，其次 manifest。"""
    if explicit:
        _check_yaml_name(explicit, 'cosyvoice_config_yaml')
        if not os.path.isfile(os.path.join(cosy_dir, explicit)):
            raise FileNotFoundError(f'{cosy_dir} 下没有 {explicit}')
        return explicit
    manifest = os.path.join(cosy_dir, MANIFEST)
    if os.path.isfile(manifest):
        with open(manifest, encoding='utf-8') as f:
            name = json.load(f).get('config_yaml')
        if name is not None:
            _check_yaml_name(name, MANIFEST)
            if os.path.isfile(os.path.join(cosy_dir, name)):
                return name
    for name in YAML_CANDIDATES:
        if os.path.isfile(os.path.join(cosy_dir, name)):
            return name
    raise FileNotFoundError(f'{cosy_dir} 下没有 {" / ".join(YAML_CANDIDATES)}')


def check_decoder_dir(cosy_dir: str) -> None:
    missing = [f for f in REQUIRED_FILES if not os.path.isfile(os.path.join(cosy_dir, f))]
    if missing:
        raise FileNotFoundError(f'{cosy_dir} 缺 {missing}（需要 Fun-CosyVoice3-0.5B 目录）')


def bundle_speech_decoder(cosy_dir: str, model_dir: str, config_yaml: Optional[str] = None) -> str:
    """把声码器、配置和可用的音色参考组件拷到 `<model_dir>/speech_decoder/`，返回该目录。"""
    check_decoder_dir(cosy_dir)
    yaml_name = find_config_yaml(cosy_dir, config_yaml)
    dst = os.path.join(model_dir, SPEECH_DECODER_DIR)
    tmp = dst + '.tmp'
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    files = {}
    for name in REQUIRED_FILES + (yaml_name,) + OPTIONAL_FILES:
        src = os.path.join(cosy_dir, name)
        if os.path.isfile(src):
            shutil.copy2(src, os.path.join(tmp, name))
            files[name] = os.path.getsize(src)
    with open(os.path.join(tmp, MANIFEST), 'w', encoding='utf-8') as f:
        json.dump({'config_yaml': yaml_name, 'files': files,
                   'has_campplus': 'campplus.onnx' in files}, f, indent=2, ensure_ascii=False)
    shutil.rmtree(dst, ignore_errors=True)
    os.replace(tmp, dst)
    return dst


def verify_pinned_files(cosy_dir: str, manifest: Optional[str] = None) -> None:
    """加载前比对 `scripts/checkpoint_sha256.txt` 里钉住的 `speech_decoder/` 文件摘要。

    清单为空（权重尚未发布）时什么都不做；列出的文件缺失或摘要不一致则报错，由调用方决定是否继续。
    """
    manifest = manifest or os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'scripts', 'checkpoint_sha256.txt')
    try:
        with open(manifest, encoding='utf-8') as f:
            lines = f.readlines()
    except OSError:
        return
    prefix = SPEECH_DECODER_DIR + '/'
    for n, line in enumerate(lines, 1):
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        digest, _, rel = line.partition(' ')
        if not rel.strip().startswith(prefix):
            continue
        name = rel.strip()[len(prefix):]
        if name in ('', '..') or '/' in name:
            raise ValueError(f'{manifest}:{n} 的路径不合法: {rel.strip()!r}')
        path = os.path.join(cosy_dir, name)
        if not os.path.isfile(path):
            raise FileNotFoundError(f'{cosy_dir} 缺少清单钉住的文件 {name}')
        h = hashlib.sha256()
        with open(path, 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''):
                h.update(chunk)
        if h.hexdigest() != digest.lower():
            raise ValueError(f'{path} 与 scripts/checkpoint_sha256.txt 中钉住的 SHA-256 不一致')


def resolve_speech_decoder(model_dir: str, explicit: Optional[str] = None,
                           config_yaml: Optional[str] = None) -> Tuple[str, str]:
    """返回 (声码器目录, yaml 名)。找不到时报错并列出查找过的来源。"""
    candidates = []
    if explicit:
        candidates.append(explicit)
    candidates.append(os.path.join(model_dir, SPEECH_DECODER_DIR))
    for cand in candidates:
        if cand and all(os.path.isfile(os.path.join(cand, f)) for f in REQUIRED_FILES):
            return cand, find_config_yaml(cand, config_yaml)
    if explicit:
        check_decoder_dir(explicit)                               # 给出具体缺哪个文件
    raise FileNotFoundError(
        f'找不到 flow/HiFT：已查 {candidates}。用 --cosyvoice_dir 指向 Fun-CosyVoice3-0.5B，'
        f'或导出时加 --cosyvoice_dir 把声码器打包进模型目录')
