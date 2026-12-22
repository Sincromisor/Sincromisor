"""流式推理脚本（`infer_streaming` / `infer_offline`）共用的部分。

两个脚本的模型加载、采样、Thinker 增量前向、驱动循环里的公共步骤（上下文初始化、喂音频、构造
talker 条件、终止判定、整句合成）以及 CLI 的公共参数与运行环境初始化逻辑相同，差别只在各自的
默认值与可选项上。这里放超集实现，脚本通过关键字参数选择各自的行为。
"""
import json
import os
import sys
import time

import torch

from data.stream_tokens import register_stream_tokens, streaming_token_ids  # noqa: E402
from model.base_model import VoxtralAudioProcessor  # noqa: E402
from model.modeling_streaming_si import StreamingSIForConditionalGeneration  # noqa: E402
from model.voxtral_compat import VoxtralFeatureExtractor  # noqa: E402
from inference.infer_s2st import CampplusSpeaker, build_source_prompt  # noqa: E402
from inference.output_paths import safe_row_id  # noqa: E402

SR = 16000
OUT_SR = 24000
# 流式模型训练口径（train_simul.sh：SI_MAX_AUDIO_SEC=30、max_length=1024；数据 rechunk_D，640ms 基础块）。
# 训练数据实际最长 24.9s（> 20s 的约 0.1%），25～30s 的输入超出训练分布。
# 当前随仓库文档分发的 4B 流式 checkpoint（checkpoint-29773）按 3x640ms 的决策块继续
# 训练，沿用它需设 1920。
CHUNK_MS = 1920
MS_PER_MEL_FRAME = 10            # 16kHz / hop 160 → 100Hz mel
MEL_HOP = 160
STFT_LOOKAHEAD_SEC = 0.0125      # mel 帧 center=True：最后一帧要看到 n_fft/2 = 200 个样本之后
DEFAULT_MAX_AUDIO_SEC = 30.0     # Voxtral 编码器上限（1500 帧 @50Hz）
DEFAULT_MAX_LENGTH = 1024
MAX_TEXT_TOKENS = 256            # 训练 max_target_len
MAX_TAIL_STEPS = 8               # 源读完后最多再走几个 0 帧步等模型说完
INSTRUCTION = '\nTranslate the streaming speech into {tgt} simultaneously:\n'
LANG_NAME = {'zh': 'Chinese', 'cmn': 'Chinese', 'zho': 'Chinese', 'yue': 'Cantonese',
             'en': 'English', 'eng': 'English', 'ja': 'Japanese', 'ko': 'Korean'}
NO_SPACE_LANGS = ('zh', 'cmn', 'zho', 'yue', 'ja', 'jpn', 'th', 'tha')


def log(msg):
    print(msg, file=sys.stdout, flush=True)


def collapse_ok(res):
    """True 表示生成正常。静音码字占比高（token 种类占比低）
    且语音长度明显超过源音频，就是塌缩。"""
    t = res.get('speech_tokens') or []
    if not t:
        return False
    uniq = len(set(t)) / len(t)
    over = res['speech_sec'] > 1.6 * res['source_sec'] + 1.0
    return not (uniq < 0.3 and over)


# ---------------------------------------------------------------------------
# 模型
# ---------------------------------------------------------------------------
def load_model(model_dir, dtype='bfloat16', *, answer_cond_only=False):
    """加载已合并的自包含模型目录。

    `model_dir` 必须是从 Hugging Face 下载的**已合并**自包含目录（Thinker/Talker/Voxtral 音频塔
    权重均已就位，LoRA 已 `merge_and_unload` 并写回底座）；只有 LoRA 增量的 adapter 目录不是
    完整模型，需先合并。推理全程不 import `peft`。
    `answer_cond_only`：True 时拒绝 talker_cond_positions 不是 answer 的 checkpoint（整句流式驱动
    自建 talker 条件、绕过了 build_cond_mask，见 `infer_streaming`）。
    """
    from transformers import AutoTokenizer

    model = StreamingSIForConditionalGeneration.from_pretrained(
        model_dir, dtype=getattr(torch, dtype))
    tokenizer = AutoTokenizer.from_pretrained(model_dir)
    # 与训练一致：容量取 config.vocab_size（4B 变体 248k，见 register_streaming_si.py）
    register_stream_tokens(tokenizer, capacity=int(model.config.vocab_size))
    ids = streaming_token_ids(tokenizer)
    model = model.eval()
    if answer_cond_only:
        # 实验 b 的 talker_cond_positions 只在离线路径里实现过：整句流式驱动的条件是逐 WRITE 步自建 am
        # （见 talker_condition 里的 `am[0, -len(delta):] = 1` → gather_answer_hidden），绕过了
        # build_cond_mask，所以 audio / audio+answer 的 checkpoint 会**静默**退回"只取译文位置"，
        # 与训练口径不符。宁可报错也不要出一份看似正常的错结果。
        cond_pos = str(getattr(model.config, 'talker_cond_positions', 'answer') or 'answer')
        if cond_pos != 'answer':
            raise SystemExit(
                f'该 checkpoint 的 talker_cond_positions={cond_pos!r}，但流式推理尚未支持\n'
                '（需同步更新流式条件构造与音频、译文 token 的对齐）。\n\n'
                ' 并解决音频 12.5Hz 与译文 token 粒度在交错下的对齐；见\n'
                '实验 b 的评测请走离线路径 infer_s2st.py。')
    return model, tokenizer, ids


# ---------------------------------------------------------------------------
# 采样
# ---------------------------------------------------------------------------
def _pick(logits, temperature, top_p, ban_above=None, allow=()):
    """ban_above：屏蔽 >= 该 id 的 token（特殊 token 区）；allow：其中的例外。"""
    scores = logits.float()
    if ban_above is not None:
        saved = {t: scores[t].clone() for t in allow}
        scores[ban_above:] = -float('inf')
        for t, v in saved.items():
            scores[t] = v
    if top_p and top_p > 0 and temperature and temperature > 0:
        probs = (scores / temperature).softmax(-1)
        sp, idx = probs.sort(descending=True)
        keep = (sp.cumsum(-1) - sp) < top_p
        sp = sp * keep
        return int(idx[torch.multinomial(sp / sp.sum(), 1)])
    return int(scores.argmax())


class HiddenSoFar:
    """增量模式下 thinker 输出的替身：`last_hidden_state` 是到目前为止全部位置的末层 hidden。"""

    def __init__(self, pieces):
        self._pieces = list(pieces)
        self._cat = None

    @property
    def last_hidden_state(self):
        if self._cat is None:
            self._cat = torch.cat(self._pieces, dim=1)
        return self._cat


class ThinkerRunner:
    """对 `embeds`（只追加、不回退的 embedding 列表）做 thinker 前向，返回 (末位 logits, thinker 输出)。

    `use_cache=True`：每次只喂上次之后新追加的部分，线性注意力状态与 KV 留在缓存里
    （Qwen3.5 兼容实现见 `qwen3_5_compat.py`）；返回的输出覆盖全部位置（talker 条件要取译文增量的 hidden）。
    `use_cache=False`：每次整段重算（旧行为，对照用）。
    `graph=True`（需 use_cache 且 CUDA、thinker 为 Qwen3.5）且给了 `static`：改用定长缓存 + CUDA Graph。
    `static`：无参可调用，返回本脚本懒建的 `Qwen3_5StaticRunner`（或 None）；由各脚本子类传入。
    talker 条件取中间层（`talker_bridge_layer >= 0`）时需要逐层 hidden，退回整段重算。
    """

    def __init__(self, model, embeds, use_cache=True, graph=True, *, static=None):
        layer = getattr(model.config, 'talker_bridge_layer', -1)
        self.model, self.embeds = model, embeds
        self.use_cache = bool(use_cache) and (layer is None or layer < 0)
        self.cache, self.fed, self.hidden, self.last = None, 0, [], None
        self.n_forward = 0
        self.static = None
        if self.use_cache and graph and static is not None:
            self.static = static()
            if self.static is not None:
                self.static.reset()

    def discard_consumed_inputs(self):
        """A live WRITE has used its hidden states. Keep unfed tokens and all model state."""
        del self.embeds[:self.fed]
        self.fed = 0
        self.hidden.clear()
        self.last = None

    def __call__(self):
        if not self.use_cache:
            self.n_forward += 1
            layer = getattr(self.model.config, 'talker_bridge_layer', -1)
            out = self.model.thinker(inputs_embeds=torch.cat(self.embeds, dim=1),
                                     output_hidden_states=layer is not None and layer >= 0)
            return self.model.lm_head(out.last_hidden_state[:, -1])[0], out
        if self.fed == len(self.embeds):          # 没有新输入：结果不变
            return self.last
        self.n_forward += 1
        new = torch.cat(self.embeds[self.fed:], dim=1)
        self.fed = len(self.embeds)
        if self.static is not None:
            h = self.static(new).clone()           # 图的输出缓冲下次会被覆盖
        else:
            out = self.model.thinker(inputs_embeds=new, past_key_values=self.cache, use_cache=True)
            self.cache = out.past_key_values
            h = out.last_hidden_state
        self.hidden.append(h)
        self.last = (self.model.lm_head(h[:, -1])[0], HiddenSoFar(self.hidden))
        return self.last


def sample_delta(embeds, run, tok_emb, pick, chunk_id, eos_id, wait_id, *,
                 ban_above, temperature, top_p, max_tokens=256, history=None, constrain=None):
    """逐 token 生成一段译文增量，采到终止符（`<|chunk|>` / eos / `<|wait|>`）为止。

    终止符不进 embeds（下一步由驱动循环喂 `<|chunk|>`，与训练布局一致）。
    返回 (delta, out, term)：out 是最后一个译文 token 已进入序列后的 thinker 输出，
    其末尾 len(delta) 个位置就是本段译文的 hidden（talker 条件用）；term 是命中的终止符
    （触顶时为 None）。`run` 是 `ThinkerRunner`（增量缓存或整段重算）。
    `constrain`：防重复约束 f(logits, gen)，作用在 history（此前各段译文）+ 本段已生成部分上。
    只屏蔽普通译文 token，终止符不受影响；不给 `constrain` 即不约束。
    """
    hist = list(history or [])
    delta, logits, out, term = [], None, None, None
    for _ in range(max(0, int(max_tokens))):
        logits, out = run()           # 序列已含此前全部译文 token
        if constrain is not None:
            logits = constrain(logits, hist + delta)
        tok = pick(logits, temperature, top_p, ban_above=ban_above,
                   allow=(wait_id, chunk_id, eos_id))
        if tok in (chunk_id, eos_id, wait_id):
            term = tok
            break
        delta.append(tok)
        embeds.append(tok_emb(tok))
    if delta and term is None:        # 触顶退出：最后一个 token 还没进 out
        logits, out = run()
    return delta, out, term


# ---------------------------------------------------------------------------
# 驱动循环的公共步骤（两个脚本的 stream_translate 共用）
# ---------------------------------------------------------------------------
class StreamContext:
    """驱动循环的只读上下文：token id、词表边界、指令 embedding 与源音频 mel。

    初始化顺序（tok_emb → mel → 指令 embedding）在两个脚本中相同，且都不消耗随机数。
    """

    def __init__(self, model, tokenizer, ids, mel_fn, wav16, tgt_lang, device):
        self.wait_id, self.write_id, self.chunk_id, self.src_end_id = ids
        self.device = device
        self.audio_pad_id = int(model.config.audio_ids[0])
        self.eos_id = int(tokenizer.eos_token_id)
        # thinker 侧只屏蔽特殊 token 区（tokenizer 基础词表之后：<|im_end|>、audio_pad、流式 token…），
        # 需要的终止符 / 决策 token 由 allow 放开。注意不能用 talker_vocab_size（那是语音码本大小）。
        self.ban_above = int(tokenizer.vocab_size)
        lang = (tgt_lang or 'en').lower()
        self.space_lang = lang not in NO_SPACE_LANGS
        self.emb_layer = model.thinker.embed_tokens
        self.dtype = self.emb_layer.weight.dtype
        self.mel = mel_fn(torch.from_numpy(wav16), sr=SR).unsqueeze(0).to(device)   # (1,128,T)，100Hz
        self.t_mel = self.mel.size(-1)
        self.embeds = [self.emb_layer(torch.tensor(
            [tokenizer.encode(INSTRUCTION.format(tgt=LANG_NAME.get(lang, tgt_lang or 'English')),
                              add_special_tokens=False)], device=device))]

    def tok_emb(self, i):
        return self.emb_layer(torch.tensor([[int(i)]], device=self.device))


def feed_audio_chunk(model, ctx, vcache, start, end, n_frames, is_last, src_done):
    """喂一块音频：`<|chunk|>` + audio_pad×n（+ 源读完的 `<|src_end|>`，只发一次）。

    音频取 ctx.mel 的 [start, end) 帧。返回 (更新后的 vcache, 更新后的 src_done)。
    """
    ctx.embeds.append(ctx.tok_emb(ctx.chunk_id))
    if n_frames > 0:
        feats, vcache = model.encode_audio_chunk(ctx.mel[..., start:end], cache=vcache)
        if feats.size(1) > 0:
            pad_ids = torch.full((1, int(feats.size(1))), ctx.audio_pad_id, device=ctx.device)
            filled = model.inject_audio_features(pad_ids, ctx.emb_layer(pad_ids), [feats[0]])
            ctx.embeds.append(filled.to(ctx.dtype))
    if is_last and not src_done:
        ctx.embeds.append(ctx.tok_emb(ctx.src_end_id))
        src_done = True
    return vcache, src_done


def talker_condition(model, ctx, out, delta, cond_mode, write_hidden, cum_delta):
    """talker 条件：本步译文增量所在位置的 thinker hidden（末层）。

    `cond_mode='cum'`：用截至本步的全部译文 hidden（对照用），`write_hidden` 原地追加；
    'step'：只用本步增量。`cum_delta`（截至本步的全部译文 token）原地更新：'cum' 追加，'step' 替换为本步增量。
    返回 talker 条件张量。
    """
    am = torch.zeros((1, out.last_hidden_state.size(1)), dtype=torch.long, device=ctx.device)
    if cond_mode == 'cum':
        write_hidden.append(model.pick_bridge_hidden(out)[0, -len(delta):])
        cond_h = torch.cat(write_hidden, dim=0).unsqueeze(0)
        cum_delta.extend(delta)
    else:
        am[0, -len(delta):] = 1
        cond_h, lens = model.gather_answer_hidden(model.pick_bridge_hidden(out), am)
        cond_h = cond_h[:, :int(lens[0])]
        cum_delta[:] = delta
    return model.build_stream_talker_condition(cond_h, torch.tensor([cum_delta], device=ctx.device))


def append_text(ctx, tokenizer, delta, pieces):
    """把一段译文增量接到 `pieces`（按语言决定是否加空格），返回该段文本。"""
    text = tokenizer.decode(delta, skip_special_tokens=True)
    pieces.append(((' ' if ctx.space_lang else '') if pieces else '') + text.strip())
    return text


def term_name(term, chunk_id, eos_id, wait_id):
    """sample_delta 返回的终止符 id → 名字；触顶（None）记为 cap。"""
    return {chunk_id: 'chunk', eos_id: 'eos', wait_id: 'wait', None: 'cap'}[term]


def loop_stop_reason(*, term, dec, src_done, eos_id, wait_id, tail_steps, max_tail_steps,
                     n_text, max_text_tokens, i, n_steps):
    """驱动循环每步末尾的终止判定，返回 (stop 原因或 None, 更新后的 tail_steps)。

    判定顺序与原内联代码一致：译文后 eos → 源读完后的 WAIT → 尾步上限 → 译文 token 上限 → 步数兜底。
    """
    if term == eos_id:                     # 译文写完且模型给出 Thinker EOS
        return 'eos', tail_steps
    if src_done and dec == wait_id:        # 源读完后 WAIT：训练布局里紧跟 eos
        return 'eos', tail_steps
    if src_done:
        tail_steps += 1
        if tail_steps > max_tail_steps:
            return 'tail_cap', tail_steps
    if n_text >= max_text_tokens:
        return 'max_text_tokens', tail_steps
    if i > n_steps + max_tail_steps + 1:   # 兜底，正常不会走到
        return 'max_steps', tail_steps
    return None, tail_steps


def make_result(*, pieces, n_text, steps, speech_tokens, state, tail, t_tail, stop, wav16, run,
                embeds, max_length, extra=None):
    """stream_translate 的返回 dict（两个脚本相同的基础字段；`extra` 为各脚本自己的字段）。"""
    res = dict(text=''.join(pieces).strip(), text_pieces=pieces, text_token_total=n_text,
               steps=steps, speech_tokens=speech_tokens, speech_stop=state.last_stop_reason,
               tail_speech_tokens=len(tail), tail_elapsed_sec=round(t_tail, 4),
               n_write=sum(1 for s in steps if s.get('decision') == 'write'),
               n_wait=sum(1 for s in steps if s.get('decision') == 'wait'),
               fill_rate=round(state.fill_rate, 3), segcap_rate=round(state.segcap_fallback_rate, 3),
               stop=stop, source_sec=round(wav16.size / SR, 2),
               speech_sec=round(len(speech_tokens) / 25.0, 2), n_forward=run.n_forward,
               thinker_cache=run.use_cache, thinker_graph=run.static is not None,
               talker_graph=state.graph is not None,
               seq_len=sum(int(e.size(1)) for e in embeds))
    res.update(extra or {})
    # 训练序列上限（max_length）：超过不截断（会丢后半段音频），只标记为训练分布外
    res['over_train_length'] = res['seq_len'] > max_length
    return res


def decode_whole_utterance(model, res, speech_tokens, *, speaker, source_prompt, ode_steps, wav16):
    """非实时：整句 speech token 一次过声码器，结果写进 `res`（没有 speech token 时只记 prompt 信息）。"""
    if speech_tokens:
        t_voc = time.perf_counter()
        emb = speaker(wav16) if speaker is not None else None
        p_tok, p_feat = source_prompt if source_prompt is not None else (None, None)
        wav = model.decode_speech(speech_tokens, spk_emb=emb, ode_steps=ode_steps,
                                  prompt_speech_tokens=p_tok, prompt_feat=p_feat)
        res['wav'] = wav.detach().float().cpu().numpy().reshape(-1)
        res['vocoder_sec'] = round(time.perf_counter() - t_voc, 4)   # 整句一次合成；延迟评测按 token 比例摊到各段
    res['source_prompt_tokens'] = 0 if source_prompt is None else int(len(source_prompt[0]))


# ---------------------------------------------------------------------------
# CLI 的公共部分
# ---------------------------------------------------------------------------
def add_common_args(ap):
    """两个脚本完全相同的命令行参数（顺序与原脚本一致）。"""
    ap.add_argument('--model_dir', required=True,
                    help='已合并的自包含模型目录（从 Hugging Face 下载）')
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument('--audio', help='单条源音频')
    src.add_argument('--input_jsonl',
                     help='批量：每行 {"id","audio","tgt_lang"}；id 只允许字母、数字和 . _ -（用作输出文件名）')
    ap.add_argument('--tgt_lang', default=None, help='单条模式的目标语言（en / zh）')
    ap.add_argument('--out_dir', required=True)
    ap.add_argument('--device', default='cuda:0' if torch.cuda.is_available() else 'cpu')
    ap.add_argument('--dtype', default='bfloat16', choices=['float32', 'bfloat16', 'float16'])
    ap.add_argument('--cosyvoice_repo', default=None,
                    help='默认用仓库自带的 model/third_party 里 vendor 的 CosyVoice 代码子集'
                         '（不需要在线下载/克隆）；传此参数可改用外部 git clone --recursive 的官方仓库')
    ap.add_argument('--cosyvoice_dir', default=None, help='缺省用 <model_dir>/speech_decoder')
    ap.add_argument('--no_vocoder', action='store_true', help='不合成波形，只输出译文与 speech token')
    ap.add_argument('--no_speaker', action='store_true', help='不提取说话人向量（零向量）')


def add_generation_args(ap, extra=None):
    """两个脚本完全相同的生成相关参数（第一段：到 --cond_mode 为止）。

    `extra`：可选的回调，在 `--max_speech_tokens` 与 `--cond_mode` 之间插入脚本专属的参数。
    """
    ap.add_argument('--max_length', type=int, default=DEFAULT_MAX_LENGTH,
                    help='训练序列上限，超过只标记 over_train_length，不截断')
    ap.add_argument('--no_thinker_cache', action='store_true',
                    help='thinker 每个 token 整段重算（旧行为，对照增量缓存用）')
    ap.add_argument('--no_thinker_graph', action='store_true',
                    help='thinker 不用定长缓存 + CUDA Graph（动态缓存 eager）')
    ap.add_argument('--no_talker_graph', action='store_true',
                    help='talker 不用 CUDA Graph（eager + DynamicCache，旧行为）')
    ap.add_argument('--max_speech_tokens', type=int, default=750)
    if extra is not None:
        extra(ap)
    ap.add_argument('--cond_mode', default='step', choices=['step', 'cum'],
                    help="talker 条件：step = 只用本步增量（默认）；cum = 截至本步的全部译文")


def add_sampling_args(ap):
    """两个脚本完全相同的生成相关参数（第二段）。

    与 `add_generation_args` 之间由各脚本插入自己的参数（--retry 等），以保持原有的参数顺序。
    """
    ap.add_argument('--ode_steps', type=int, default=5)
    ap.add_argument('--talker_top_k', type=int, default=25)
    ap.add_argument('--talker_top_p', type=float, default=0.8)
    ap.add_argument('--seed', type=int, default=0)
    ap.add_argument('--limit', type=int, default=None)


def load_rows(args):
    """按 --audio / --input_jsonl 得到待处理行，并应用 --limit。"""
    if args.audio:
        if not args.tgt_lang:
            raise SystemExit('单条模式需要 --tgt_lang')
        rows = [dict(id=os.path.splitext(os.path.basename(args.audio))[0],
                     audio=args.audio, tgt_lang=args.tgt_lang)]
    else:
        rows = [json.loads(line) for line in open(args.input_jsonl) if line.strip()]
        for n, r in enumerate(rows, 1):
            safe_row_id(r.get('id'), f'{args.input_jsonl} 第 {n} 行')
    return rows[:args.limit] if args.limit else rows


def setup_runtime(args, *, require_speaker=False):
    """加载模型、声码器与说话人向量提取器。

    返回 (model, tokenizer, ids, mel_fn, speaker, decode, dec_dir, prompter)。
    `require_speaker`：True 时缺少 campplus.onnx 直接报错（而不是静默退回零向量）。
    """
    model, tokenizer, ids = load_model(args.model_dir, dtype=args.dtype)
    model = model.to(args.device)
    log(f'[infer] 流式 token: wait={ids[0]} write={ids[1]} chunk={ids[2]} src_end={ids[3]}')
    mel_fn = VoxtralAudioProcessor(VoxtralFeatureExtractor.from_pretrained(args.model_dir))
    speaker, decode = None, not args.no_vocoder
    dec_dir = None
    if decode:
        from model.speech_decoder import resolve_speech_decoder
        dec_dir, yaml = resolve_speech_decoder(args.model_dir, args.cosyvoice_dir, None)
        repo = args.cosyvoice_repo
        model.config.talker_config_yaml = yaml
        model.attach_speech_decoder(dec_dir, device=args.device, cosyvoice_repo=repo, strict=True)
        onnx = os.path.join(dec_dir, 'campplus.onnx')
        if not args.no_speaker:
            if require_speaker and not os.path.isfile(onnx):
                raise SystemExit('streaming需要campplus.onnx；明确不用说话人条件请加--no_speaker')
            if os.path.isfile(onnx):
                speaker = CampplusSpeaker(onnx)
        log(f'[infer] 声码器: {dec_dir}')
    prompter = build_source_prompt(args.source_prompt and decode, dec_dir, args.prompt_tokenizer)
    return model, tokenizer, ids, mel_fn, speaker, decode, dec_dir, prompter


def log_attempt(rid, seed, res, ok):
    """打印一次生成尝试的译音时长与 token 多样性。"""
    n_uniq = len(set(res['speech_tokens']))
    log(f'[infer] {rid} seed={seed}: 译音 {res["speech_sec"]}s / 源 '
        f'{res["source_sec"]}s，token 种类 {n_uniq}'
        f'（{n_uniq / max(len(res["speech_tokens"]), 1):.2f}）→ '
        f'{"正常" if ok else "判定塌缩"}')


def record_failure(r, exc, summary, results):
    """批量评测里单条失败：打印堆栈、计入 failed、写入结果，不中断后续条目。"""
    import traceback
    log(f'[infer] {r["id"]} 失败: {type(exc).__name__}: {exc}')
    traceback.print_exc()
    summary['failed'] += 1
    results.append(dict(id=r['id'], status='failed', error=f'{type(exc).__name__}: {exc}'))


def write_outputs(args, results, summary):
    """写 results.jsonl 与 summary.json，并打印 summary。"""
    with open(os.path.join(args.out_dir, 'results.jsonl'), 'w') as f:
        for res in results:
            f.write(json.dumps(res, ensure_ascii=False) + '\n')
    json.dump(summary, open(os.path.join(args.out_dir, 'summary.json'), 'w'),
              ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False))
