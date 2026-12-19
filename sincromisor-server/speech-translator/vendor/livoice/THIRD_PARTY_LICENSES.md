# 第三方组件与许可明细

本仓库的原创代码以 [Apache License 2.0](LICENSE) 授权。下表列出随仓库分发的第三方代码、以及运行时依赖的外部模型与库。

**重要**：模型权重**不随本仓库分发**（将托管在 Hugging Face Hub）。是否可商用、是否允许再分发，取决于各自的权重与基座模型许可条款，与本仓库代码的 Apache-2.0 许可无关。

## 一、随仓库分发的第三方代码（vendored）

| 组件 | 位置 | 上游 | 许可证 | 许可证全文 |
| :--- | :--- | :--- | :--- | :--- |
| CosyVoice（Flow / HiFT 子集） | `model/third_party/cosyvoice/` | [FunAudioLLM/CosyVoice](https://github.com/FunAudioLLM/CosyVoice) | Apache-2.0 | [`LICENSE-CosyVoice.txt`](model/third_party/LICENSE-CosyVoice.txt) |
| Matcha-TTS（CFM / transformer 子集） | `model/third_party/matcha/` | [shivammehta25/Matcha-TTS](https://github.com/shivammehta25/Matcha-TTS) | MIT | [`LICENSE-MatchaTTS.txt`](model/third_party/LICENSE-MatchaTTS.txt) |

vendor 的范围、裁剪理由与可独立验证方式见 [`model/third_party/NOTICE.md`](model/third_party/NOTICE.md)。各源文件保留了上游的版权头。

## 二、基座模型与权重（需自行获取，遵循各自许可）

下表的许可证是**外部事实**，来自各上游的官方声明，核实日期 2026-11-26。上游随时可能修改模型卡的许可字段，因此这张表不是最终依据——发布前请跑一遍核对脚本，以脚本的实时结果为准：

```bash
python scripts/check_model_licenses.py          # 查上游模型卡 + 查本文档
python scripts/check_model_licenses.py --offline # 离线，只查本文档与代码内声明的漂移
```

脚本的声明值是唯一来源（`scripts/check_model_licenses.py` 的 `SPECS`），改本表时须同步改脚本，否则离线检查会失败。

| 组件 | 用途 | 上游 | 许可证 | 备注 |
| :--- | :--- | :--- | :--- | :--- |
| LIVoice-Simul-4B 合并权重 | 同传模型整体权重 | Hugging Face Hub（`tencent/LIVoice-Simul-4B`） | 见其模型卡 | 由下方 Apache-2.0 基座合并而来，但训练数据来源另行确认 |
| Qwen3-0.6B | Talker 结构基座 | [Qwen/Qwen3-0.6B](https://huggingface.co/Qwen/Qwen3-0.6B) | Apache-2.0 | 可用作商用基座，无附加限制 |
| Qwen3.5-4B | Thinker 基座 | [Qwen/Qwen3.5-4B](https://huggingface.co/Qwen/Qwen3.5-4B) | Apache-2.0 | 可用作商用基座，无附加限制 |
| Voxtral-Mini-4B-Realtime-2602 | 流式音频编码器 | [mistralai/Voxtral-Mini-4B-Realtime-2602](https://huggingface.co/mistralai/Voxtral-Mini-4B-Realtime-2602) | Apache-2.0 | Mistral 官方模型卡标注 Apache 2.0 |
| Fun-CosyVoice3-0.5B（Flow / HiFT 权重） | 声码器 | [FunAudioLLM/Fun-CosyVoice3-0.5B-2512](https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512) | Apache-2.0 | 代码与权重同为 Apache-2.0，无「仅研究」条款 |
| `campplus.onnx` | 说话人 embedding | [iic/speech_campplus_sv_zh-cn_16k-common](https://www.modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common) | Apache-2.0 | 3D-Speaker 系模型，只在 ModelScope 声明，需人工复核 |

## 三、Python 依赖

完整清单见 [`requirements.txt`](requirements.txt)。主要依赖及其许可证：

| 依赖 | 许可证 |
| :--- | :--- |
| PyTorch / torchaudio | BSD-3-Clause |
| transformers / huggingface_hub | Apache-2.0 |
| numpy | BSD-3-Clause |
| soundfile（libsndfile） | BSD-3-Clause / LGPL-2.1（libsndfile） |
| librosa | ISC |
| onnxruntime | MIT |
| HyperPyYAML / hydra-core / omegaconf | Apache-2.0 / MIT / BSD-3-Clause |
| PyYAML | MIT |
| x-transformers | MIT |
| conformer / diffusers / einops | MIT / Apache-2.0 / MIT |
| silero-vad | MIT |
| fla-core | MIT |

传递依赖以其自身声明为准。可用 `pip-licenses` 生成完整清单：

```bash
pip install pip-licenses && pip-licenses --format=markdown --with-urls
```

## 四、评测基准与演示素材

| 项目 | 说明 |
| :--- | :--- |
| RealSI / ACL / FLEURS 评测集 | 均为公开学术数据集，使用时请遵循各数据集自身的许可条款；本仓库不分发任何数据集样本 |
| 演示视频（`assets/videos/`） | 随仓库分发，**不在 Apache-2.0 覆盖范围内**。素材的版权与对外使用授权由发布方单独确认，转载或再分发前须取得相应授权 |
| Logo（`assets/livoice-logo.png`） | 项目标识。商标权不随 Apache-2.0 许可证授予，使用时应避免暗示与项目的官方关联或背书 |

## 五、再分发须知

再分发本仓库时，请：

1. 保留 [`LICENSE`](LICENSE) 与 `model/third_party/` 下的两份许可证全文；
2. 保留各源文件中的上游版权头；
3. 在衍生作品中说明修改内容；
4. 不要暗示获得上游模型（Qwen / Mistral / CosyVoice）的额外授权。
