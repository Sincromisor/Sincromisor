"""Qwen3.5 文本主干的实现（仅训练前向所需部分），兼容 transformers 4.57 与 5.x。

本实现最初为 transformers 4.57.3 而写：它没有 `qwen3_5`（>=5.x 才有），但有结构同源的 `qwen3_next`。
Qwen3.5 文本塔 = Qwen3-Next 去掉 MoE（全部 dense MLP），线性注意力的输入投影改为分开的
`in_proj_qkv / in_proj_z / in_proj_b / in_proj_a`（Qwen3-Next 是融合的 `in_proj_qkvz / in_proj_ba`
且需要 `fix_query_key_value_ordering` 重排）。其余组件直接复用 transformers 自带的 qwen3_next：
门控全注意力（q_proj 输出 query+gate、q/k_norm、部分旋转 RoPE）、(1+w) 的 RMSNorm、
门控 RMSNorm、MLP、torch 版 chunk/recurrent gated delta rule（有 fla / causal-conv1d 时走加速核）。
在 5.x 下继续使用本实现是为了保持与既有 checkpoint 的加载方式和数值不变；与版本相关的差异
（掩码接口、缓存状态的位置、加速核的分派方式）都按 `_TRANSFORMERS_MAJOR` 分支处理。

参数名与官方 `Qwen3_5ForCausalLM` 一一对应（`model.layers.N.linear_attn.in_proj_qkv.weight` ...）。
官方多模态发布（`Qwen3_5ForConditionalGeneration`）的键是 `model.language_model.*`，由
`export_streaming_si.py` 去掉 `language_model.` 前缀后加载；`mtp.*` / `model.visual.*` 不使用。

RoPE：官方为 interleaved mRoPE（mrope_section=[11,11,10]）。纯文本输入时 t/h/w 三路位置相同，
mRoPE 退化为普通 1D RoPE（partial_rotary_factor=0.25 => 旋转维 64），这里按 1D 实现。
等价性由 `test_qwen3_5_compat.py` 与 transformers 5.x 官方实现逐元素对拍保证（含右 padding、跨 64 的 chunk）。

增量缓存（推理用，`use_cache=True` / `past_key_values=`）：状态容器复用 transformers 的
动态缓存（全注意力层存 KV；线性注意力层存卷积尾部与 delta rule 递归状态）：
4.x 用 `Qwen3NextDynamicCache`，5.x 用按 config 建层的 `DynamicCache`（见 `new_cache`）。
与 qwen3_next 不同，这里**每次可以追加任意多个 token**（流式同传每步追加 `<|chunk|>` + 一块音频），
qwen3_next 只在单 token 时才续算、多 token 会把线性注意力状态清零重来。续算方式：
卷积把上次输入的最后 `kernel-1` 帧拼在新输入前面；delta rule 以上次的递归状态为初始状态。
只支持 batch=1 或无 padding 的批（流式推理只追加、从不回退）。等价性见 `test_qwen3_5_compat.py`
（增量逐块前向与整段前向对拍）。

依赖：`transformers`（含 `transformers.models.qwen3_next`）、`torch`，以及 `base_model` 里判断
transformers 主版本号的常量；若环境装有 `fla` / `causal-conv1d`，门控 delta rule / 因果卷积会自动走
对应加速核，否则回退到纯 torch 实现（功能等价，更慢）。
"""
import importlib
import inspect

import torch
import torch.nn.functional as F
from torch import nn
from transformers import GenerationMixin, PretrainedConfig, PreTrainedModel, DynamicCache
from transformers.activations import ACT2FN
from transformers.masking_utils import create_causal_mask
from transformers.modeling_layers import GradientCheckpointingLayer
from transformers.modeling_outputs import BaseModelOutputWithPast, CausalLMOutputWithPast
from transformers.models.qwen3_next import modeling_qwen3_next as _qn

from .base_model import _TRANSFORMERS_MAJOR, tied_weights_keys

# gated delta rule 的加速核入口。
# 4.x：fla 装好后模块级名字 fused_recurrent_/chunk_gated_delta_rule 才非 None，需要手动选择；
# 5.x：这两个名字不存在，torch_* 函数带自动分派装饰器（装了 fla 且输入在 GPU 上就用 fla，否则纯 torch），
# 所以直接指向 torch_* 即可，调用处「GPU 上用加速核」的判断保持不变。
if _TRANSFORMERS_MAJOR >= 5:
    CHUNK_DELTA_RULE = _qn.torch_chunk_gated_delta_rule
    FUSED_RECURRENT_DELTA_RULE = _qn.torch_recurrent_gated_delta_rule
else:
    CHUNK_DELTA_RULE = _qn.chunk_gated_delta_rule
    FUSED_RECURRENT_DELTA_RULE = _qn.fused_recurrent_gated_delta_rule


def fla_kernels_available():
    """是否安装了 fla 的 gated delta rule 加速核（CUDA Graph 录制路径的预检用）。"""
    if _TRANSFORMERS_MAJOR < 5:
        return CHUNK_DELTA_RULE is not None and FUSED_RECURRENT_DELTA_RULE is not None
    try:
        importlib.import_module('fla.ops.gated_delta_rule')   # 与 transformers 5.x 的分派装饰器使用同一导入路径
    except ImportError:
        return False
    return True


def _linear_states(cache, layer_idx):
    """线性注意力层的 (卷积尾部状态表, 递归状态表, 该层的状态下标)。

    4.x：状态挂在缓存对象顶层、按层号索引；5.x：状态放在该层自己的缓存层对象里，状态下标固定为 0。
    """
    if _TRANSFORMERS_MAJOR >= 5:
        layer = cache.layers[layer_idx]
        return layer.conv_states, layer.recurrent_states, 0
    return cache.conv_states, cache.recurrent_states, layer_idx


def _cached_length(cache, config):
    """缓存里已有的 token 数（新输入的位置从它开始编号）。

    5.x 的 DynamicCache.get_seq_length() 默认看第 0 层，而第 0 层通常是不存 KV 的线性注意力层（恒为 0），
    所以要取第一个全注意力层的长度。
    """
    if cache is None:
        return 0
    if _TRANSFORMERS_MAJOR < 5:
        return cache.get_seq_length()
    first_full = next((i for i, kind in enumerate(config.layer_types) if kind == 'full_attention'), 0)
    return int(cache.get_seq_length(first_full))


QWEN3_5_TEXT_FIELDS = (
    'vocab_size', 'hidden_size', 'intermediate_size', 'num_hidden_layers', 'num_attention_heads',
    'num_key_value_heads', 'head_dim', 'hidden_act', 'max_position_embeddings', 'rms_norm_eps',
    'rope_theta', 'partial_rotary_factor', 'attention_bias', 'attention_dropout', 'layer_types',
    'linear_conv_kernel_dim', 'linear_key_head_dim', 'linear_value_head_dim', 'linear_num_key_heads',
    'linear_num_value_heads', 'tie_word_embeddings', 'initializer_range')


class Qwen3_5TextCompatConfig(PretrainedConfig):      # pylint: disable=invalid-name  # 与官方 Qwen3_5* 命名对齐
    """Qwen3.5 文本塔配置（字段语义与官方 `Qwen3_5TextConfig` 相同，默认值为 Qwen3.5-4B）。"""

    model_type = 'streaming_si_qwen3_5_text'

    def __init__(self, vocab_size=248320, hidden_size=2560, intermediate_size=9216, num_hidden_layers=32,
                 num_attention_heads=16, num_key_value_heads=4, head_dim=256, hidden_act='silu',
                 max_position_embeddings=262144, rms_norm_eps=1e-6, rope_theta=10000000.0,
                 partial_rotary_factor=0.25, attention_bias=False, attention_dropout=0.0, layer_types=None,
                 linear_conv_kernel_dim=4, linear_key_head_dim=128, linear_value_head_dim=128,
                 linear_num_key_heads=16, linear_num_value_heads=32, tie_word_embeddings=True,
                 initializer_range=0.02, full_attention_interval=4, **kwargs):
        self.vocab_size = vocab_size
        self.hidden_size = hidden_size
        self.intermediate_size = intermediate_size
        self.num_hidden_layers = num_hidden_layers
        self.num_attention_heads = num_attention_heads
        self.num_key_value_heads = num_key_value_heads
        self.head_dim = head_dim
        self.hidden_act = hidden_act
        self.max_position_embeddings = max_position_embeddings
        self.rms_norm_eps = rms_norm_eps
        self.rope_theta = rope_theta
        self.rope_scaling = None
        self.partial_rotary_factor = partial_rotary_factor
        self.attention_bias = attention_bias
        self.attention_dropout = attention_dropout
        self.layer_types = list(layer_types) if layer_types else [
            'full_attention' if (i + 1) % full_attention_interval == 0 else 'linear_attention'
            for i in range(num_hidden_layers)]
        if len(self.layer_types) != num_hidden_layers or not set(self.layer_types) <= {
                'linear_attention', 'full_attention'}:
            raise ValueError(f'layer_types 非法: {self.layer_types}')
        self.linear_conv_kernel_dim = linear_conv_kernel_dim
        self.linear_key_head_dim = linear_key_head_dim
        self.linear_value_head_dim = linear_value_head_dim
        self.linear_num_key_heads = linear_num_key_heads
        self.linear_num_value_heads = linear_num_value_heads
        self.initializer_range = initializer_range
        self.use_cache = False
        super().__init__(tie_word_embeddings=tie_word_embeddings, **kwargs)


class Qwen3_5GatedDeltaNet(nn.Module):               # pylint: disable=invalid-name  # 与官方 Qwen3_5* 命名对齐
    """Qwen3.5 的 Gated DeltaNet（分开的输入投影；无缓存训练前向）。"""

    def __init__(self, config, layer_idx):
        super().__init__()
        self.hidden_size = config.hidden_size
        self.num_v_heads = config.linear_num_value_heads
        self.num_k_heads = config.linear_num_key_heads
        self.head_k_dim = config.linear_key_head_dim
        self.head_v_dim = config.linear_value_head_dim
        self.key_dim = self.head_k_dim * self.num_k_heads
        self.value_dim = self.head_v_dim * self.num_v_heads
        self.conv_kernel_size = config.linear_conv_kernel_dim
        self.layer_idx = layer_idx
        self.activation = config.hidden_act
        self.act = ACT2FN[config.hidden_act]
        self.conv_dim = self.key_dim * 2 + self.value_dim
        self.conv1d = nn.Conv1d(self.conv_dim, self.conv_dim, bias=False, kernel_size=self.conv_kernel_size,
                                groups=self.conv_dim, padding=self.conv_kernel_size - 1)
        self.in_proj_qkv = nn.Linear(self.hidden_size, self.key_dim * 2 + self.value_dim, bias=False)
        self.in_proj_z = nn.Linear(self.hidden_size, self.value_dim, bias=False)
        self.in_proj_b = nn.Linear(self.hidden_size, self.num_v_heads, bias=False)
        self.in_proj_a = nn.Linear(self.hidden_size, self.num_v_heads, bias=False)
        self.dt_bias = nn.Parameter(torch.ones(self.num_v_heads))
        self.A_log = nn.Parameter(torch.log(  # pylint: disable=invalid-name  # 参数名须与官方权重一致
            torch.empty(self.num_v_heads).uniform_(0, 16)))
        # 始终用 torch 版门控 RMSNorm（fla 的 FusedRMSNormGated 需在 CUDA 上构造，参数名相同）
        self.norm = _qn.Qwen3NextRMSNormGated(self.head_v_dim, eps=config.rms_norm_eps)
        self.out_proj = nn.Linear(self.value_dim, self.hidden_size, bias=False)

    def _conv(self, mixed_qkv, seq_len):
        if _qn.causal_conv1d_fn is not None and mixed_qkv.is_cuda:
            # The HF fallback names the input hidden_states; the optional CUDA kernel calls it x.
            return _qn.causal_conv1d_fn(mixed_qkv, weight=self.conv1d.weight.squeeze(1), bias=self.conv1d.bias,
                                        activation=self.activation, seq_idx=None)
        return F.silu(self.conv1d(mixed_qkv)[:, :, :seq_len])

    def _conv_cached(self, mixed_qkv, seq_len, cache):
        """带缓存的因果卷积：前面拼上次输入的最后 kernel-1 帧（首次为零，与训练前向相同）。"""
        conv_states, _, slot = _linear_states(cache, self.layer_idx)
        prev = conv_states[slot]
        if prev is None:
            out = self._conv(mixed_qkv, seq_len)
            full = F.pad(mixed_qkv, (self.conv_kernel_size - 1, 0))
        else:
            full = torch.cat([prev.to(mixed_qkv.dtype), mixed_qkv], dim=-1)
            out = F.silu(F.conv1d(full, self.conv1d.weight, self.conv1d.bias, groups=self.conv_dim))
        conv_states[slot] = full[:, :, -(self.conv_kernel_size - 1):].contiguous()
        return out

    def forward(self, hidden_states, attention_mask=None, cache=None):
        hidden_states = _qn.apply_mask_to_padding_states(hidden_states, attention_mask)
        batch_size, seq_len, _ = hidden_states.shape
        mixed_qkv = self.in_proj_qkv(hidden_states).transpose(1, 2)
        mixed_qkv = (self._conv(mixed_qkv, seq_len) if cache is None
                     else self._conv_cached(mixed_qkv, seq_len, cache)).transpose(1, 2)
        z = self.in_proj_z(hidden_states).reshape(batch_size, seq_len, -1, self.head_v_dim)
        b = self.in_proj_b(hidden_states)
        a = self.in_proj_a(hidden_states)
        query, key, value = torch.split(mixed_qkv, [self.key_dim, self.key_dim, self.value_dim], dim=-1)
        query = query.reshape(batch_size, seq_len, -1, self.head_k_dim)
        key = key.reshape(batch_size, seq_len, -1, self.head_k_dim)
        value = value.reshape(batch_size, seq_len, -1, self.head_v_dim)
        beta = b.sigmoid()
        g = -self.A_log.float().exp() * F.softplus(a.float() + self.dt_bias)   # fp16 下 A 可能为 -inf
        if self.num_v_heads // self.num_k_heads > 1:
            query = query.repeat_interleave(self.num_v_heads // self.num_k_heads, dim=2)
            key = key.repeat_interleave(self.num_v_heads // self.num_k_heads, dim=2)
        fast = query.is_cuda and CHUNK_DELTA_RULE is not None
        if cache is not None and seq_len == 1:
            rule = FUSED_RECURRENT_DELTA_RULE if (
                query.is_cuda and FUSED_RECURRENT_DELTA_RULE is not None) \
                else _qn.torch_recurrent_gated_delta_rule
        else:
            rule = CHUNK_DELTA_RULE if fast else _qn.torch_chunk_gated_delta_rule
        _, recurrent_states, slot = _linear_states(cache, self.layer_idx) if cache is not None else (None, None, 0)
        init = None if cache is None else recurrent_states[slot]
        core, state = rule(query, key, value, g=g, beta=beta, initial_state=init,
                           output_final_state=cache is not None, use_qk_l2norm_in_kernel=True)
        if cache is not None:
            recurrent_states[slot] = state
        core = self.norm(core.reshape(-1, self.head_v_dim), z.reshape(-1, self.head_v_dim))
        return self.out_proj(core.reshape(batch_size, seq_len, -1))


class Qwen3_5CompatDecoderLayer(GradientCheckpointingLayer):   # pylint: disable=invalid-name  # 与官方 Qwen3_5* 命名对齐
    def __init__(self, config, layer_idx):
        super().__init__()
        self.layer_type = config.layer_types[layer_idx]
        if self.layer_type == 'linear_attention':
            self.linear_attn = Qwen3_5GatedDeltaNet(config, layer_idx)
        else:
            self.self_attn = _qn.Qwen3NextAttention(config, layer_idx)
            # transformers 5.x の版によって forward のキャッシュ引数名が cache / past_key_values の
            # どちらにもなり得るため、初期化時に実シグネチャから 1 回だけ判定する。
            self._cache_kw = (
                'cache'
                if _TRANSFORMERS_MAJOR >= 5
                and 'cache' in inspect.signature(self.self_attn.forward).parameters
                else 'past_key_values'
            )
        self.mlp = _qn.Qwen3NextMLP(config, intermediate_size=config.intermediate_size)
        self.input_layernorm = _qn.Qwen3NextRMSNorm(config.hidden_size, eps=config.rms_norm_eps)
        self.post_attention_layernorm = _qn.Qwen3NextRMSNorm(config.hidden_size, eps=config.rms_norm_eps)

    def forward(self, hidden_states, position_embeddings, attention_mask=None, linear_attn_mask=None,
                past_key_values=None, cache=None, **kwargs):
        # 5.x 的注意力层用 cache= 传缓存（past_key_values= 已废弃），4.x 用 past_key_values=
        past_key_values = past_key_values if past_key_values is not None else cache
        residual = hidden_states
        hidden_states = self.input_layernorm(hidden_states)
        if self.layer_type == 'linear_attention':
            hidden_states = self.linear_attn(hidden_states, attention_mask=linear_attn_mask, cache=past_key_values)
        else:
            hidden_states, _ = self.self_attn(hidden_states=hidden_states, attention_mask=attention_mask,
                                              position_embeddings=position_embeddings,
                                              **{self._cache_kw: past_key_values}, **kwargs)
        hidden_states = residual + hidden_states
        residual = hidden_states
        hidden_states = residual + self.mlp(self.post_attention_layernorm(hidden_states))
        return hidden_states


class Qwen3_5CompatPreTrainedModel(PreTrainedModel):           # pylint: disable=invalid-name  # 与官方 Qwen3_5* 命名对齐
    config_class = Qwen3_5TextCompatConfig
    base_model_prefix = 'model'
    supports_gradient_checkpointing = True
    _no_split_modules = ['Qwen3_5CompatDecoderLayer']
    _supports_sdpa = True
    _supports_flash_attn = True

    def _init_weights(self, module):
        super()._init_weights(module)
        if isinstance(module, Qwen3_5GatedDeltaNet):
            module.dt_bias.data.fill_(1.0)
            module.A_log.data.uniform_(0, 16).log_()
        elif isinstance(module, _qn.Qwen3NextRMSNorm):
            module.weight.data.zero_()       # (1 + weight) 形式，零初始化即单位缩放


class Qwen3_5CompatTextModel(Qwen3_5CompatPreTrainedModel):     # pylint: disable=invalid-name  # 与官方 Qwen3_5* 命名对齐
    def __init__(self, config):
        super().__init__(config)
        self.embed_tokens = nn.Embedding(config.vocab_size, config.hidden_size)
        self.layers = nn.ModuleList(
            [Qwen3_5CompatDecoderLayer(config, i) for i in range(config.num_hidden_layers)])
        self.norm = _qn.Qwen3NextRMSNorm(config.hidden_size, eps=config.rms_norm_eps)
        self.rotary_emb = _qn.Qwen3NextRotaryEmbedding(config=config)
        self.gradient_checkpointing = False
        self.post_init()

    def get_input_embeddings(self):
        return self.embed_tokens

    def set_input_embeddings(self, value):
        self.embed_tokens = value

    def new_cache(self):
        """空的增量缓存（全注意力层 KV + 线性注意力层卷积/递归状态）。"""
        # 5.x 起由通用 DynamicCache 按 config.layer_types 建立各层状态；4.x 用 qwen3_next 的专用缓存类
        return (DynamicCache(config=self.config) if _TRANSFORMERS_MAJOR >= 5
                else _qn.Qwen3NextDynamicCache(self.config))

    def forward(self, input_ids=None, attention_mask=None, position_ids=None, past_key_values=None,
                inputs_embeds=None, use_cache=False, output_hidden_states=False, **kwargs):
        if (input_ids is None) == (inputs_embeds is None):
            raise ValueError('input_ids / inputs_embeds 必须且只能给一个')
        if inputs_embeds is None:
            inputs_embeds = self.embed_tokens(input_ids)
        if use_cache and past_key_values is None:
            past_key_values = self.new_cache()
        cache = past_key_values
        if cache is not None and attention_mask is not None and not bool(torch.all(attention_mask == 1)):
            raise NotImplementedError('增量缓存不支持带 padding 的 attention_mask（线性注意力状态会被污染）')
        seq_len = inputs_embeds.shape[1]
        past_len = _cached_length(cache, self.config)
        cache_position = torch.arange(past_len, past_len + seq_len, device=inputs_embeds.device)
        if position_ids is None:
            position_ids = cache_position.unsqueeze(0)
        if _TRANSFORMERS_MAJOR >= 5:
            # 5.x：签名为 (config, inputs_embeds, attention_mask, cache, position_ids)，不再传 cache_position
            causal_mask = create_causal_mask(self.config, inputs_embeds, attention_mask, cache, position_ids)
        else:
            causal_mask = create_causal_mask(config=self.config, input_embeds=inputs_embeds,
                                             attention_mask=attention_mask, cache_position=cache_position,
                                             past_key_values=cache, position_ids=position_ids)
        linear_mask = None if attention_mask is None or bool(torch.all(attention_mask == 1)) else attention_mask
        position_embeddings = self.rotary_emb(inputs_embeds, position_ids)
        hidden_states = inputs_embeds
        all_hidden = [hidden_states] if output_hidden_states else None
        for layer in self.layers:
            hidden_states = layer(hidden_states, position_embeddings, attention_mask=causal_mask,
                                  linear_attn_mask=linear_mask, cache=cache,
                                  position_ids=position_ids, cache_position=cache_position)
            if output_hidden_states:
                all_hidden.append(hidden_states)
        hidden_states = self.norm(hidden_states)
        if output_hidden_states:
            all_hidden[-1] = hidden_states      # 与 transformers 4.57 Qwen3Model 相同：末项为 norm 后输出
        return BaseModelOutputWithPast(last_hidden_state=hidden_states, past_key_values=cache,
                                       hidden_states=tuple(all_hidden) if output_hidden_states else None)


# 类名与官方 Qwen3_5* 命名保持一致
class Qwen3_5CompatForCausalLM(Qwen3_5CompatPreTrainedModel, GenerationMixin):  # pylint: disable=invalid-name
    _tied_weights_keys = tied_weights_keys('lm_head.weight', 'model.embed_tokens.weight')

    def __init__(self, config):
        super().__init__(config)
        self.model = Qwen3_5CompatTextModel(config)
        self.vocab_size = config.vocab_size
        self.lm_head = nn.Linear(config.hidden_size, config.vocab_size, bias=False)
        self.post_init()

    def get_input_embeddings(self):
        return self.model.embed_tokens

    def set_input_embeddings(self, value):
        self.model.embed_tokens = value

    def get_output_embeddings(self):
        return self.lm_head

    def set_output_embeddings(self, value):
        self.lm_head = value

    def forward(self, input_ids=None, attention_mask=None, position_ids=None, inputs_embeds=None,
                labels=None, output_hidden_states=False, **kwargs) -> CausalLMOutputWithPast:
        out = self.model(input_ids=input_ids, attention_mask=attention_mask, position_ids=position_ids,
                         inputs_embeds=inputs_embeds, output_hidden_states=output_hidden_states, **kwargs)
        logits = self.lm_head(out.last_hidden_state)
        loss = None
        if labels is not None:
            loss = self.loss_function(logits=logits, labels=labels, vocab_size=self.config.vocab_size)
        return CausalLMOutputWithPast(loss=loss, logits=logits, hidden_states=out.hidden_states,
                                      past_key_values=out.past_key_values)


def text_config_from_official(raw: dict) -> dict:
    """官方 config.json（`qwen3_5` 多模态或 `qwen3_5_text`）-> Qwen3_5TextCompatConfig 的 kwargs。"""
    tc = raw.get('text_config', raw) if raw.get('model_type') == 'qwen3_5' else raw
    if tc.get('model_type') not in ('qwen3_5_text', None):
        raise ValueError(f'不是 Qwen3.5 文本配置: model_type={tc.get("model_type")!r}')
    if tc.get('attn_output_gate', True) is not True:
        raise ValueError('兼容实现假定 attn_output_gate=True（Qwen3.5 全系如此）')
    if tc.get('mlp_only_layers') or tc.get('num_experts'):
        raise ValueError('兼容实现只支持 dense Qwen3.5（不含 MoE 层）')
    rope = dict(tc.get('rope_parameters') or tc.get('rope_scaling') or {})
    if rope.get('rope_type', 'default') != 'default':
        raise ValueError(f'兼容实现只支持 default RoPE，收到 {rope}')
    out = {k: tc[k] for k in QWEN3_5_TEXT_FIELDS if k in tc}
    out['rope_theta'] = float(rope.get('rope_theta', tc.get('rope_theta', 10000000.0)))
    out['partial_rotary_factor'] = float(rope.get('partial_rotary_factor', tc.get('partial_rotary_factor', 0.25)))
    out['tie_word_embeddings'] = bool(raw.get('tie_word_embeddings', tc.get('tie_word_embeddings', True)))
    return out
