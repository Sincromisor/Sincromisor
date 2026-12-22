# 第三方代码：CosyVoice3 flow/HiFT 声码器

本目录只是**代码**（Python class 定义），不含任何模型权重。权重不随仓库分发，需按
README「快速开始 · 准备同传权重」一节取得，最终落地为 `speech_decoder/flow.pt`、
`speech_decoder/hift.pt` 与 `campplus.onnx`。

之所以把这部分代码 vendor 进仓库：`model/model_si.py::load_cosy_flow_hift` 用
[HyperPyYAML](https://github.com/speechbrain/HyperPyYAML) 解析 `cosyvoice3.yaml`，yaml 里的
`!new:cosyvoice.flow.flow.CausalMaskedDiffWithDiT` 这类写法需要能 `import cosyvoice...`——而
CosyVoice 官方不发 pip 包，常规做法是靠 `--cosyvoice_repo` 指向一份 `git clone --recursive`
的官方仓库。本仓库默认直接用这里 vendor 的子集，不需要克隆/在线下载源码；`--cosyvoice_repo`
仍保留作为可选的"覆盖成外部仓库"的逃生通道（比如要试官方更新版本）。

## 来源与版本

- `cosyvoice/`：[FunAudioLLM/CosyVoice](https://github.com/FunAudioLLM/CosyVoice)，Apache-2.0
  （见 `LICENSE-CosyVoice.txt`）。
- `matcha/`：[shivammehta25/Matcha-TTS](https://github.com/shivammehta25/Matcha-TTS)
  （CosyVoice 的 `third_party/Matcha-TTS` git submodule），MIT（见 `LICENSE-MatchaTTS.txt`）。

## 这不是官方源码的完整镜像

只保留了构造 `cosyvoice3.yaml` 里 `flow` / `hift` 两个节点（Fun-CosyVoice3-0.5B 用的
`CausalMaskedDiffWithDiT` + `CausalHiFTGenerator`）所需的最小闭包：

- `cosyvoice/flow/`、`cosyvoice/transformer/`、`cosyvoice/hifigan/{generator,f0_predictor}.py`、
  `cosyvoice/utils/{class_utils,common,mask,onnx,file_utils}.py`、`cosyvoice/llm/llm.py`、
  `cosyvoice/cli/model.py`：后两个不是构造 flow/hift 直接要用的，但 `utils/class_utils.py`
  作为"按类型找 Model 包装类"的注册表，模块级会 `import` 它们，所以必须一起带上。
- `matcha/models/components/{decoder,transformer,flow_matching}.py` +
  `matcha/utils/pylogger.py`：`cosyvoice/flow/flow_matching.py` 的 `BASECFM` 基类在 Matcha-TTS 里。

删掉的部分（官方仓库里存在，但本项目这条路径完全不会 import 到）：训练数据管线
（`cosyvoice/dataset/`、`cosyvoice/bin/`）、官方文本分词器（`cosyvoice/tokenizer/`）、
vLLM 推理后端（`cosyvoice/vllm/`）、用户态 `CosyVoice`/`CosyVoice2`/`CosyVoice3`
门面类与前端（`cosyvoice/cli/cosyvoice.py`、`cosyvoice/cli/frontend.py`）、Matcha-TTS 自己的
CLI/训练/数据/文本前端/GAN 判别器部分（`matcha/{app,cli,train}.py`、`matcha/data/`、
`matcha/text/`、`matcha/hifigan/`、`matcha/models/{matcha_tts,baselightningmodule}.py`）。
`matcha/utils/__init__.py`、`matcha/models/__init__.py`、`matcha/__init__.py`
在上游本就是空文件（命名空间占位），`matcha/utils/__init__.py` 在上游会顺带
`import hydra` / `lightning` / `rich` / `gdown` / `matplotlib` / `wget`
（训练用的 `instantiate_callbacks` 等），这里改成了空文件——只影响
`from matcha.utils import instantiate_callbacks` 这种包级重导出的写法，我们用的
`from matcha.utils.pylogger import get_pylogger` 是直接 import 子模块，不受影响。

对上游文件的另一处修改：`matcha/utils/pylogger.py` 里的 `rank_zero_only` 原本从 `lightning` 导入，
这里换成了等价的本地实现（只在 0 号进程执行日志调用），因此推理路径不需要安装 lightning 及其
依赖（torchmetrics / rich / matplotlib）。

是否完整、能否独立工作，已经用真实 `cosyvoice3.yaml` + HyperPyYAML 跑过一次端到端构造验证
（`flow`/`hift` 实例均成功建出、参数量符合预期），而不仅仅是 `import` 不报错。

## 如果以后想用更新的官方版本

显式传 `--cosyvoice_repo /path/to/CosyVoice`（`git clone --recursive`）即可临时切回外部仓库，
优先级高于本目录；或者直接用新版本覆盖本目录对应文件（注意检查 `class_utils.py` 等文件新增的
`import`，需要的话把新文件也拷过来）。
