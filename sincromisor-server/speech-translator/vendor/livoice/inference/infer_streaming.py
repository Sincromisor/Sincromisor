"""流式同传推理：源音频按 640ms 分块进入，每块后由模型决定等/说，说出时立刻发声。

与流式模型的训练布局逐 token 一致：

    [instr]
    <|chunk|> <|audio_pad|>×n_0 [<|src_end|>] <|wait|>
    <|chunk|> <|audio_pad|>×n_1                <|W|>  译文增量_1
    ...
    <|W|>  译文增量_K  <eos>

驱动循环：每步先喂一块音频（`<|chunk|>` + audio_pad，源读完再补 `<|src_end|>`），然后采一个决策
token —— `<|wait|>` 就继续喂下一块，`<|W|>` 就采一段译文增量，用这段增量的 thinker hidden 做
talker 条件、立刻生成语音，再交回控制权。

用法（单条 / 批量二选一）：

    # 从 Hugging Face 下载的已合并自包含目录：
    # 声码器（Flow/HiFT）代码默认用仓库自带的 model/third_party vendor 子集，不需要 --cosyvoice_repo
    python -m inference.infer_streaming --model_dir <合并后目录> \
        --input_jsonl eval.jsonl --out_dir out

eval.jsonl 每行：`{"id": "...", "audio": "/path/x.wav", "tgt_lang": "en"}`
产出：`out/<id>.wav`（24kHz）、`out/results.jsonl`（逐步时间线）、`out/summary.json`。

两种模式
--------
* **默认（离线驱动）**：整段 wav 先读入，各块按算力尽快喂；整句末尾一次过声码器。CA 延迟由
  `stream_segments.py` 推算（已读源 + 本句累计墙钟 + 声码器耗时按 token 比例摊），即 SimulEval
  `elapsed` 口径，假设计算与等音频串行。说话人向量 / 源语音 prompt 用整句音频；塌缩时换 seed 重试。
* **`--realtime`（真流式，与 API 实测同口径）**：
  1. 按源音频时钟喂块：第 i 块要等到墙钟到达「该块末尾 + STFT 半窗」时刻才喂（落后则不等，
     积压真实计入）；时钟零点 = 开始推流（会话初始化不计入，与 API 建连后开始推流一致）。
  2. 每段 WRITE 的 speech token 立刻经 `decode_speech_segment` 合成（跨段延续解码会话），
     每块 PCM 产出时记录墙钟时刻（GPU 已同步）。该时刻就是客户端「收到这块音频」的时刻，
     `stream_segments.py` 直接拿它当 emit_ca，不再推算。
  3. 只用已到达的音频：说话人向量与源语音 prompt 共用一个滑动窗口（最近 `--window_sec`，默认 10s），
     每段 WRITE 合成前一起刷新，两者取自同一段源音频（`--prompt_sec / --prompt_position` 只用于默认模式）。
  4. 不做塌缩重试（实时场景拿不到整句结果再重来）。
  默认三级流水（`RealtimePipeline`）：thinker 在主线程按实时节奏读音频、做读写决策；talker、
  声码器各一条线程 + 独立 CUDA stream；窗口刷新在 CPU 线程里与 talker 并行提前算。关键路径上只剩
  thinker，长段合成不再阻塞后续音频的读取。`--rt_serial` 退回单线程串行（计算慢于实时会累积为 `lag_sec`）。
"""
import argparse
import os
import sys
import time

import numpy as np
import torch



from model.model_si import TalkerStreamState  # noqa: E402

from inference.infer_s2st import (add_source_prompt_args, load_wav16,  # noqa: E402
                                  _ban_consecutive_repeats, _ban_repeat_ngrams)
from inference.infer_common import (  # noqa: E402
    CHUNK_MS, DEFAULT_MAX_AUDIO_SEC, DEFAULT_MAX_LENGTH, INSTRUCTION, LANG_NAME, MAX_TAIL_STEPS,
    MAX_TEXT_TOKENS, MEL_HOP, MS_PER_MEL_FRAME, NO_SPACE_LANGS, OUT_SR, SR, STFT_LOOKAHEAD_SEC,
    StreamContext, ThinkerRunner as _ThinkerRunnerBase, _pick, add_common_args, add_generation_args,
    add_sampling_args,
    append_text, collapse_ok, log,
    decode_whole_utterance, feed_audio_chunk, load_rows, load_model as _load_model, loop_stop_reason, log_attempt,
    make_result, record_failure, sample_delta, setup_runtime, talker_condition, term_name, write_outputs,
)
from inference.source_prompt import load_wav24  # noqa: E402
from inference.output_paths import output_path  # noqa: E402

# 其他模块（live_session / dual_thinker / infer_s2st 等）从本脚本导入的公共名字
__all__ = ['CHUNK_MS', 'INSTRUCTION', 'LANG_NAME', 'MAX_TAIL_STEPS', 'MAX_TEXT_TOKENS', 'MS_PER_MEL_FRAME',
           'NO_SPACE_LANGS', 'OUT_SR', 'SR', 'ThinkerRunner', 'load_model', 'log', 'sample_delta', '_pick']


# ---------------------------------------------------------------------------
# 模型
# ---------------------------------------------------------------------------
def load_model(model_dir, dtype='bfloat16'):
    """加载方式见 `infer_common.load_model`。

    本脚本的整句流式驱动逐 WRITE 步自建 talker 条件（见 `talker_condition`），绕过了 build_cond_mask，
    所以只接受 `talker_cond_positions=answer` 的 checkpoint；其余情况宁可报错也不出一份看似正常的错结果。
    """
    return _load_model(model_dir, dtype, answer_cond_only=True)


# ---------------------------------------------------------------------------
# 采样
# ---------------------------------------------------------------------------
class ThinkerRunner(_ThinkerRunnerBase):
    """增量 / 整段 thinker 前向，见 `infer_common.ThinkerRunner`。

    本脚本通过支持 ring 缓存与双 Thinker 槽位的 `thinker_static_runner` 懒建 CUDA Graph runner。
    """

    def __init__(self, model, embeds, use_cache=True, graph=True, *, ring=False, graph_lens=None):
        extra = {} if graph_lens is None else dict(graph_lens=graph_lens)
        super().__init__(model, embeds, use_cache, graph,
                         static=lambda: thinker_static_runner(model, ring=ring, **extra))


def thinker_static_runner(model, max_len=2048, graph_lens=(1, 9, 10), *, ring=False, slot=0):
    """模型上懒建一个 `Qwen3_5StaticRunner`（首次建时录图）；非 CUDA 或非 Qwen3.5 thinker 返回 None。

    `slot>0` 取互相独立的另一份缓存（双 Thinker 的备用侧，见 `dual_thinker.py`）；权重共用。
    已有 runner 时只补录缺的 `graph_lens`（会清零其状态，所以必须在序列开始前调用）。"""
    th = model.thinker
    # 没装 fla 时没有 fused recurrent 核，torch 版实现会在录图过程中分配显存，CUDA Graph 录不下来。
    # 这种情况退回动态缓存 eager 路径（等价于 --no_thinker_graph），数值结果不变，只慢一些。
    from model.qwen3_5_compat import fla_kernels_available
    if ring and not fla_kernels_available():
        return None
    if next(th.parameters()).device.type != 'cuda' or not hasattr(th.layers[0], 'layer_type'):
        return None
    name = ('_thinker_static_ring' if ring else '_thinker_static') + (f'_{int(slot)}' if slot else '')
    r = model.__dict__.get(name)
    if r is None or r.max_len < max_len:
        from model.qwen3_5_static import Qwen3_5StaticRunner
        r = Qwen3_5StaticRunner(th, max_len=max_len, graph_lens=graph_lens, ring=ring)
        r.prepare()
        model.__dict__[name] = r
    else:
        r.ensure_graphs(graph_lens)       # 缺的长度补录；调用方随后会 reset()
    return r


def repeat_constraint(no_repeat_ngram_size=0, max_consecutive_repeats=0):
    """译文防重复约束（与 `infer_s2st.generate_text` 同一实现）；两项都为 0 时返回 None（旧行为）。

    返回 f(logits, gen)，gen 是本句至今的全部译文 token（跨段累计，循环可能跨 `<|chunk|>` 延续）。
    """
    n, r = int(no_repeat_ngram_size or 0), int(max_consecutive_repeats or 0)
    if n <= 0 and r <= 0:
        return None

    def f(logits, gen):
        return _ban_consecutive_repeats(_ban_repeat_ngrams(logits, gen, n), gen, r)
    return f


# ---------------------------------------------------------------------------
# 真流式声码器：逐段合成，记录每块 PCM 的产出墙钟
# ---------------------------------------------------------------------------
class RealtimeVocoder:
    """`--realtime` 用：每段 WRITE 的 speech token 立即合成，跨段延续解码会话。

    **说话人向量与源语音 prompt 共用一个滑动窗口**，每段合成前一起刷新：
      窗口 = 已到达源音频的最近 `window_sec` 秒（不足则用全部已到达）。
      prompt（speech token + 24kHz mel）按 CosyVoice3 frontend 的方式成对截齐，得到 m 个 token，
      对应源音频 [a, a + m·40ms]；说话人向量就在**这一段**上算，保证两者描述同一段音频。
      不开 prompt 时，向量用整个窗口。
    flow 每块用新的 prompt / 向量重算全部历史、只取新增 mel；已播出的音频不受影响
    （`model_si._stream_decode_speech_impl` 续段接受新 prompt）。
    窗口不足 0.1s（CAM++ 返回 None）时整组沿用上一段。`window_sec<=0` = 首段取一次后整句固定（对照用）。
    刷新耗时计入当段延迟（记在 `window_ms`）。
    """

    def __init__(self, model, t_start, *, wav16, wav24=None, speaker=None, prompter=None,
                 ode_steps=5, window_sec=10.0):
        self.model, self.t_start = model, t_start
        self.wav16, self.wav24 = wav16, wav24
        self.speaker, self.prompter = speaker, prompter
        self.ode_steps = ode_steps
        self.window_sec = float(window_sec)
        self.session = None
        self.spk = None
        self.prompt = (None, None)
        self.updates = 0
        self.pcm = []
        self.voc_sec = 0.0
        self.window_wait_sec = 0.0

    def _wav24_span(self, a16, b16):
        if self.wav24 is not None:
            return self.wav24[int(a16 * OUT_SR / SR):int(b16 * OUT_SR / SR)]
        import torchaudio
        x = torch.from_numpy(np.ascontiguousarray(self.wav16[a16:b16], dtype=np.float32))
        return torchaudio.functional.resample(x, SR, OUT_SR).numpy()

    def want_window(self):
        """本段是否需要刷新窗口（与原串行 `_refresh` 的跳过条件一致）。"""
        if self.speaker is None and self.prompter is None:
            return False
        return not (self.session is not None and self.window_sec <= 0)

    @torch.inference_mode()
    def compute_window(self, n16):
        """纯函数（只读源音频，不改状态）：算 n16 处窗口的 prompt + 向量，可在后台线程提前算。

        返回 dict(spk, prompt, span, window_ms)；窗口太短（CAM++ 返回 None）返回 None。
        """
        t0 = time.perf_counter()
        n16 = int(n16)
        a = 0 if self.window_sec <= 0 else max(0, n16 - int(self.window_sec * SR))
        b = n16
        prompt = (None, None)
        if self.prompter is not None:
            from inference.source_prompt import TOKEN_MEL_RATIO
            tok = self.prompter.tokens(self.wav16[a:b])
            feat = self.prompter.feat(self._wav24_span(a, b))
            m = min(feat.size(1) // TOKEN_MEL_RATIO, tok.size)
            prompt = (tok[:m], feat[:, :m * TOKEN_MEL_RATIO])
            b = min(b, a + m * SR // 25)          # 截齐后 prompt 实际覆盖的源音频（25Hz token）
        spk = self.speaker(self.wav16[a:b]) if self.speaker is not None else None
        if self.speaker is not None and spk is None:
            return None                          # 窗口太短：prompt 与向量都沿用上一段，保持同源
        return dict(spk=spk, prompt=prompt, span=[round(a / SR, 3), round(b / SR, 3)],
                    window_ms=round((time.perf_counter() - t0) * 1000, 1))

    def decode(self, tokens, n16, win_future=None):
        """合成一段；返回 (本段每块 PCM 的 [产出时刻(秒，相对推流开始), 样本数], 窗口信息)。

        `win_future`：流水线模式下后台线程提前算好的窗口（`compute_window` 的 Future）；
        None = 当场算（串行模式，与原行为相同）。
        """
        t0 = time.perf_counter()
        got, wait_ms = None, None
        if win_future is not None:
            got = win_future.result()
            wait_ms = round((time.perf_counter() - t0) * 1000, 1)   # 声码器为等窗口而阻塞的时间
            self.window_wait_sec += wait_ms / 1000
        elif self.want_window():
            got = self.compute_window(int(n16))
        win = None
        if got is not None and self.want_window():   # window_sec<=0：首次成功后不再替换
            self.spk, self.prompt = got['spk'], got['prompt']
            self.updates += 1
            win = dict(span=got['span'], window_ms=got['window_ms'],
                       prompt_tokens=0 if self.prompt[0] is None else int(len(self.prompt[0])))
            if wait_ms is not None:
                win['window_wait_ms'] = wait_ms
        events = []

        def on_pcm(ch):
            x = ch.detach().float().cpu().numpy().reshape(-1)     # .cpu() 同步 GPU，时刻是真实的
            self.pcm.append(x)
            events.append([round(time.perf_counter() - self.t_start, 4), int(x.size)])

        p_tok, p_feat = self.prompt
        out = self.model.decode_speech_segment(
            list(tokens), spk_emb=self.spk, prompt_speech_tokens=p_tok, prompt_feat=p_feat,
            ode_steps=self.ode_steps, decode_session=self.session, on_pcm_chunk=on_pcm)
        self.session = out.session
        self.voc_sec += time.perf_counter() - t0
        return events, win


class RealtimePipeline:
    """`--realtime` 的三级流水：主线程（thinker）→ talker 线程 → 声码器线程，窗口刷新在 CPU 线程池。

    数据流单向：thinker 的读写决策与译文不依赖 talker / 声码器输出，talker 也不依赖声码器，
    所以主线程把每段 talker 条件放进队列就去读下一块音频，关键路径上只剩 thinker。

    * talker 线程：按序消费条件、生成本段 speech token（`TalkerStreamState` 只由它访问），
      源读完后做尾部 flush。
    * 声码器线程：按序消费 token 段，`RealtimeVocoder.decode` 合成并记录每块 PCM 产出时刻。
    * 窗口线程：主线程在 WRITE 时就提交「该步已到达音频」的窗口计算，与 talker 生成本段并行；
      声码器取这个 Future。窗口取样位置与串行模式**完全相同**，prompt 与向量仍同源同窗。
    * GPU：talker / 声码器各用一条 CUDA stream；thinker→talker 的条件张量用 event 同步并
      `record_stream`，避免缓存分配器把它提前复用。
    * talker 的 CUDA Graph 在启动线程前录好（录图期间别的线程做 cudaMalloc 会报错）。
    """

    def __init__(self, model, state, rt, *, max_speech_tokens, top_k, top_p, device):
        import queue
        import threading
        from concurrent.futures import ThreadPoolExecutor
        self.model, self.state, self.rt = model, state, rt
        self.gen_kw = dict(max_speech_tokens=max_speech_tokens, top_k=top_k, top_p=top_p)
        self.q_talk, self.q_voc = queue.Queue(), queue.Queue()
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='rt-window')
        self.errors = []
        self.speech_tokens, self.tail = [], []
        self.tail_pcm, self.tail_window, self.t_tail = [], None, None
        cuda = torch.device(device).type == 'cuda'
        self.s_talk = torch.cuda.Stream(device=device) if cuda else None
        self.s_voc = torch.cuda.Stream(device=device) if cuda else None
        g = state.graph
        if g is not None and g.graph is None:     # 预先录 talker 图，然后清空缓存
            with torch.inference_mode():
                g.step(torch.zeros_like(g.x))
            g.reset()
        self._closed = False
        self.th_talk = threading.Thread(target=self._talker, name='rt-talker', daemon=True)
        self.th_voc = threading.Thread(target=self._vocoder, name='rt-vocoder', daemon=True)
        self.th_talk.start()
        self.th_voc.start()

    def _window(self, n16):
        if self.rt.speaker is None and self.rt.prompter is None:
            return None
        return self.pool.submit(self.rt.compute_window, int(n16))

    def _stream_ctx(self, s):
        import contextlib
        return torch.cuda.stream(s) if s is not None else contextlib.nullcontext()

    # ---- 主线程调用 ----------------------------------------------------------
    def submit(self, step, cond, n16):
        ev = None
        if self.s_talk is not None:
            ev = torch.cuda.Event()
            ev.record()                           # 主线程当前 stream 上，cond 已算完
        self.q_talk.put((step, cond, ev, int(n16), self._window(n16)))

    def finish(self, n16_full):
        """源读完、thinker 结束：发尾部 flush，等两条线程收尾；线程里的异常在这里抛出。"""
        if not self._closed:
            self._closed = True
            self.q_talk.put(('tail', int(n16_full), self._window(n16_full)))
        self.th_talk.join()
        self.th_voc.join()
        self.pool.shutdown(wait=True)
        if self.errors:
            raise self.errors[0]

    def abort(self):
        if not self._closed:
            self._closed = True
            self.q_talk.put(None)
        self.th_talk.join(timeout=60)
        self.th_voc.join(timeout=60)
        self.pool.shutdown(wait=False, cancel_futures=True)

    # ---- 工作线程 ------------------------------------------------------------
    def _talker(self):
        try:
            with torch.inference_mode(), self._stream_ctx(self.s_talk):
                while True:
                    item = self.q_talk.get()
                    if item is None:
                        return
                    if item[0] == 'tail':
                        _, n16, fut = item
                        tail = list(self.model.talker.stream_generate(
                            self.state, cond_chunk=None, finalize=True, **self.gen_kw))
                        self.tail = tail
                        self.speech_tokens += tail
                        self.t_tail = time.perf_counter() - self.rt.t_start
                        if tail:
                            self.q_voc.put((None, tail, n16, fut))
                        return
                    step, cond, ev, n16, fut = item
                    if ev is not None:
                        self.s_talk.wait_event(ev)
                        cond.record_stream(self.s_talk)
                    seg = list(self.model.talker.stream_generate(
                        self.state, cond_chunk=cond, **self.gen_kw))
                    self.speech_tokens += seg
                    step.update(speech_tokens=len(seg), speech_stop=self.state.last_stop_reason,
                                talker_done_sec=round(time.perf_counter() - self.rt.t_start, 4))
                    if seg:
                        self.q_voc.put((step, seg, n16, fut))
        except BaseException as e:               # pylint: disable=broad-except  # 交给主线程 finish() 抛出
            self.errors.append(e)
        finally:
            self.q_voc.put(None)

    def _vocoder(self):
        try:
            with torch.inference_mode(), self._stream_ctx(self.s_voc):
                while True:
                    item = self.q_voc.get()
                    if item is None:
                        return
                    if self.errors:
                        continue                  # 上游已出错：排空队列即可
                    step, seg, n16, fut = item
                    events, win = self.rt.decode(seg, n16, win_future=fut)
                    if step is None:
                        self.tail_pcm, self.tail_window = events, win
                    else:
                        step['pcm'] = events
                        if win is not None:
                            step['window'] = win
        except BaseException as e:               # pylint: disable=broad-except  # 交给主线程 finish() 抛出
            self.errors.append(e)


# ---------------------------------------------------------------------------
# 单条流式推理
# ---------------------------------------------------------------------------
def _setup_realtime(model, state, *, decode, realtime, rt_pipeline, wav16, wav24, speaker, prompter,
                    ode_steps, window_sec, max_speech_tokens, top_k, top_p, device, _holder):
    """实时模式的声码器与流水线，返回 (rt, pipe, 推流时钟零点 t_start)；非实时返回 (None, None, None)。"""
    if not realtime:
        return None, None, None
    if not decode:
        raise ValueError('realtime 需要声码器（decode=True）')
    t_start = time.perf_counter()          # 推流时钟零点：会话初始化（mel、指令、CUDA Graph）不计入
    rt = RealtimeVocoder(model, t_start, wav16=wav16, wav24=wav24, speaker=speaker,
                         prompter=prompter, ode_steps=ode_steps, window_sec=window_sec)
    pipe = None
    if rt_pipeline:
        pipe = RealtimePipeline(model, state, rt, max_speech_tokens=max_speech_tokens,
                                top_k=top_k, top_p=top_p, device=device)
        rt.t_start = t_start = time.perf_counter()   # 录 talker 图的耗时不计入推流时钟
        if _holder is not None:
            _holder['pipe'] = pipe
    return rt, pipe, t_start


def _realtime_result(res, rt, *, steps, tail_pcm, tail_window, pipe, t_think, src_sec):
    """实时模式的返回字段：首包时刻、积压、流水 / 声码器耗时，以及源音频时钟上的播放时间轴与停顿统计。"""
    ev = [e for s in steps for e in s.get('pcm', [])] + tail_pcm
    res.update(realtime=True, tail_pcm=tail_pcm,
               rt_pipeline=pipe is not None, thinker_done_sec=t_think,
               vocoder_sec=round(rt.voc_sec, 4), window_wait_sec=round(rt.window_wait_sec, 4),
               first_pcm_sec=ev[0][0] if ev else None,         # 首包：推流开始 -> 第一块 PCM
               last_pcm_sec=ev[-1][0] if ev else None,
               max_lag_sec=max([s.get('lag_sec', 0.0) for s in steps] + [0.0]),
               window_sec=rt.window_sec, window_updates=rt.updates, tail_window=tail_window,
               source_prompt_tokens=0 if rt.prompt[0] is None else int(len(rt.prompt[0])))
    if rt.pcm:
        res['wav'] = np.concatenate(rt.pcm)          # 只有语音（ASR / UTMOS / SIM 用）
        # 源音频时钟上的播放波形：每块在实测产出时刻开播，前一块未播完则排队
        # （同 latency_eval.timeline：start_i = max(prev_end, emit_i)），等待处是静音
        starts, end = [], 0
        for (t, _), x in zip(ev, rt.pcm):
            st = max(end, int(round(t * OUT_SR)))
            starts.append(st)
            end = st + x.size
        tl = np.zeros(end, dtype=np.float32)
        for st, x in zip(starts, rt.pcm):
            tl[st:st + x.size] = x
        res['wav_timeline'] = tl
        gaps = [(starts[k] - (starts[k - 1] + rt.pcm[k - 1].size)) / OUT_SR for k in range(1, len(starts))]
        res.update(timeline_sec=round(end / OUT_SR, 3),
                   stall_sec=round(sum(g for g in gaps if g > 0), 3),      # 首包之后的停顿总长
                   n_stall=sum(1 for g in gaps if g > 0.05),
                   end_offset_sec=round(end / OUT_SR - src_sec, 3))
    return res


def stream_translate(*args, **kwargs):
    """见 `_stream_translate_impl`。外层只负责：主线程中途出错时回收流水线的工作线程。"""
    holder = {}
    try:
        return _stream_translate_impl(*args, _holder=holder, **kwargs)
    except BaseException:
        if holder.get('pipe') is not None:
            holder['pipe'].abort()
        raise


@torch.inference_mode()
def _stream_translate_impl(model, tokenizer, ids, mel_fn, wav16, tgt_lang, *,
                     device, chunk_ms=CHUNK_MS, max_length=DEFAULT_MAX_LENGTH,
                     max_speech_tokens=750, talker_top_k=25, talker_top_p=0.8,
                     temperature=1.0, top_p=0.0, speaker=None, ode_steps=5,
                     decode=True, max_text_tokens=MAX_TEXT_TOKENS,
                     cond_mode='step', seed=0, max_tail_steps=MAX_TAIL_STEPS, thinker_cache=True,
                     talker_graph=True, thinker_graph=True, source_prompt=None,
                     realtime=False, prompter=None, prompt_sec=10.0, prompt_position='head',
                     wav24=None, window_sec=10.0, rt_pipeline=True,
                     no_repeat_ngram_size=0, max_consecutive_repeats=0, _holder=None):
    """返回 dict：译文、逐步时间线、speech token、波形。

    `no_repeat_ngram_size` / `max_consecutive_repeats`：译文防重复约束（见 `repeat_constraint`），
    默认 0 = 旧行为。

    `cond_mode`：'step' = 每段只用本步增量的 hidden（默认）；
    'cum' = 用截至本步的全部译文 hidden（对照用）。
    `max_tail_steps`：源读完后、模型还没输出 eos 时最多再走几个 0 帧步（训练布局里
    0 帧步同样带 `<|chunk|>` 与决策）。
    `thinker_cache`：thinker 用增量缓存（默认）；False = 每个 token 整段重算（对照用）。
    `talker_graph`：talker 单 token 步用 StaticCache + CUDA Graph（默认，仅 CUDA）；False = eager。
    `thinker_graph`：thinker 增量前向用定长缓存 + CUDA Graph（默认，仅 CUDA）；False = 动态缓存 eager。
    `source_prompt`：(prompt_tokens, prompt_feat)，源语音编成的 flow 声学前缀（`source_prompt.py`）；
    None = 只用说话人向量。
    `realtime`：真流式（见模块 docstring）。此时忽略 `source_prompt`，改由 `prompter`
    （+ `wav24`）在首次 WRITE 时用已到达的音频现算；`speaker` 同理。
    `rt_pipeline`：realtime 下用三级流水（`RealtimePipeline`，默认）；False = 单线程串行（对照用）。
    """
    t_start = time.perf_counter()              # 计算感知延迟用：每步记 elapsed_sec（墙钟，自本句开始）
    ctx = StreamContext(model, tokenizer, ids, mel_fn, wav16, tgt_lang, device)
    wait_id, write_id, chunk_id, _ = ids
    eos_id, ban_above, tok_emb = ctx.eos_id, ctx.ban_above, ctx.tok_emb
    t_mel, embeds = ctx.t_mel, ctx.embeds

    run = ThinkerRunner(model, embeds, use_cache=thinker_cache, graph=thinker_graph)
    constrain = repeat_constraint(no_repeat_ngram_size, max_consecutive_repeats)
    text_hist = []                             # 本句至今的全部译文 token（防重复约束用）

    chunk_mel = max(1, int(chunk_ms // MS_PER_MEL_FRAME))
    n_steps = max(1, int(np.ceil(t_mel / chunk_mel)))
    # 决定 talker 采样路径（塌缩重试靠它）；放在这里，驱动循环的决策不受影响
    torch.manual_seed(seed)
    state = TalkerStreamState(model.talker, cuda_graph=talker_graph)
    vcache = None
    steps, speech_tokens, pieces = [], [], []
    write_hidden, cum_delta = [], []
    n_text, stop = 0, 'max_steps'
    src_sec = wav16.size / SR
    rt, pipe, t_start = _setup_realtime(
        model, state, decode=decode, realtime=realtime, rt_pipeline=rt_pipeline, wav16=wav16, wav24=wav24,
        speaker=speaker, prompter=prompter, ode_steps=ode_steps, window_sec=window_sec,
        max_speech_tokens=max_speech_tokens, top_k=talker_top_k, top_p=talker_top_p, device=device,
        _holder=_holder)

    def wait_for_arrival(step, b):
        """实时模式：等到本块音频（含 STFT 半窗）到达的时刻；已经落后就把积压记在 step 里。"""
        arrive = min(src_sec, b * MS_PER_MEL_FRAME / 1000.0 + STFT_LOOKAHEAD_SEC)
        now = time.perf_counter() - t_start
        if now < arrive:
            time.sleep(arrive - now)
        step.update(arrive_sec=round(arrive, 4), lag_sec=round(max(0.0, now - arrive), 4))

    def do_write(step, n16):
        """WRITE 步：逐 token 采一段译文增量（终止符为 <|chunk|> / eos / <|wait|>），再用它合成语音。"""
        nonlocal n_text, text_hist, speech_tokens
        delta, out, term = sample_delta(
            embeds, run, tok_emb, _pick, chunk_id, eos_id, wait_id,
            ban_above=ban_above, temperature=temperature, top_p=top_p,
            max_tokens=int(max_text_tokens) - n_text, history=text_hist, constrain=constrain)
        n_text += len(delta)
        text_hist += delta
        step['term'] = term_name(term, chunk_id, eos_id, wait_id)
        if not delta:
            return term
        # talker 条件：本步译文增量所在位置的 thinker hidden（末层）；cum_delta 由 talker_condition 原地更新
        cond = talker_condition(model, ctx, out, delta, cond_mode, write_hidden, cum_delta)
        step['text_delta'] = append_text(ctx, tokenizer, delta, pieces)
        if pipe is not None:
            # 流水线：条件交给 talker 线程，主线程直接去读下一块音频
            pipe.submit(step, cond, n16=n16)
            return term
        seg = list(model.talker.stream_generate(
            state, cond_chunk=cond, max_speech_tokens=max_speech_tokens,
            top_k=talker_top_k, top_p=talker_top_p))
        speech_tokens += seg
        step.update(speech_tokens=len(seg), speech_stop=state.last_stop_reason)
        if rt is not None and seg:
            step['pcm'], win = rt.decode(seg, n16=n16)
            if win is not None:
                step['window'] = win          # 本段 prompt + 向量取自的源音频区间与刷新耗时
        return term

    def flush_tail():
        """尾部 flush：放开 eos 让 talker 把剩余语音说完。

        返回 (tail, t_tail, t_think, tail_pcm, tail_window)；只有流水线模式有 thinker 结束时刻 t_think。
        """
        nonlocal speech_tokens
        if pipe is not None:
            t_think = time.perf_counter() - t_start      # thinker 结束时刻（流水线下主线程只跑 thinker）
            pipe.finish(wav16.size)                      # 等 talker / 声码器收尾；线程异常在此抛出
            speech_tokens, tail = pipe.speech_tokens, pipe.tail
            t_tail = pipe.t_tail if pipe.t_tail is not None else time.perf_counter() - t_start
            return tail, t_tail, t_think, pipe.tail_pcm, pipe.tail_window
        tail = list(model.talker.stream_generate(
            state, cond_chunk=None, finalize=True, max_speech_tokens=max_speech_tokens,
            top_k=talker_top_k, top_p=talker_top_p))
        speech_tokens += tail
        t_tail = time.perf_counter() - t_start
        tail_pcm, tail_window = [], None
        if rt is not None and tail:
            tail_pcm, tail_window = rt.decode(tail, n16=wav16.size)
        return tail, t_tail, None, tail_pcm, tail_window

    i, tail_steps, src_done = 0, 0, False
    while True:
        b = min(t_mel, (i + 1) * chunk_mel)
        n_frames = (b // 8 - (i * chunk_mel) // 8) if not src_done else 0
        is_last = b >= t_mel
        step = dict(step=i, source_end_ms=round(b * MS_PER_MEL_FRAME / 1000.0, 3),
                    n_audio_frames=int(n_frames), src_end=bool(is_last and not src_done),
                    tail=bool(src_done))
        if realtime and not src_done:
            wait_for_arrival(step, b)

        # ---- 喂一块音频：<|chunk|> + audio_pad×n（+ 源读完的 <|src_end|>，只发一次）----
        vcache, src_done = feed_audio_chunk(model, ctx, vcache, i * chunk_mel, b, n_frames, is_last, src_done)
        logits, _ = run()

        # ---- 决策：只允许 <|wait|> / <|W|>；源读完后也允许 eos（训练布局：src_end 后 wait + eos）----
        allow = (wait_id, write_id, eos_id) if src_done else (wait_id, write_id)
        dec = _pick(logits, temperature, top_p, ban_above=ban_above, allow=allow)
        if dec == eos_id:
            step['decision'] = 'eos'
            step['elapsed_sec'] = round(time.perf_counter() - t_start, 4)
            steps.append(step)
            stop = 'eos'
            break
        embeds.append(tok_emb(dec))
        step['decision'] = 'write' if dec == write_id else 'wait'
        term = None

        if dec == write_id:
            term = do_write(step, n16=min(wav16.size, b * MEL_HOP))
        step['elapsed_sec'] = round(time.perf_counter() - t_start, 4)   # 本步（含本段 speech token）完成时刻
        steps.append(step)
        i += 1

        stop, tail_steps = loop_stop_reason(
            term=term, dec=dec, src_done=src_done, eos_id=eos_id, wait_id=wait_id, tail_steps=tail_steps,
            max_tail_steps=max_tail_steps, n_text=n_text, max_text_tokens=max_text_tokens, i=i, n_steps=n_steps)
        if stop:
            break

    # 尾部 flush：放开 eos
    tail, t_tail, t_think, tail_pcm, tail_window = flush_tail()

    res = make_result(pieces=pieces, n_text=n_text, steps=steps, speech_tokens=speech_tokens, state=state,
                      tail=tail, t_tail=t_tail, stop=stop, wav16=wav16, run=run, embeds=embeds,
                      max_length=max_length)
    if rt is not None:
        return _realtime_result(res, rt, steps=steps, tail_pcm=tail_pcm, tail_window=tail_window,
                                pipe=pipe, t_think=t_think, src_sec=src_sec)
    if decode:
        decode_whole_utterance(model, res, speech_tokens, speaker=speaker, source_prompt=source_prompt,
                               ode_steps=ode_steps, wav16=wav16)
    return res


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_common_args(ap)
    ap.add_argument('--chunk_ms', type=int, default=CHUNK_MS)
    ap.add_argument('--max_audio_sec', type=float, default=DEFAULT_MAX_AUDIO_SEC,
                    help='源音频上限（训练时为 30s；训练数据实际 ≤ 24.9s），超出部分截掉')
    add_generation_args(ap)
    ap.add_argument('--retry', type=int, default=3,
                    help='生成结果判定为塌缩时换 seed 重试的次数（0 = 不重试）')
    add_sampling_args(ap)
    ap.add_argument('--realtime', action='store_true',
                    help='真流式：按源音频时钟喂块、逐段合成并记录每块 PCM 产出墙钟；'
                         '说话人 / prompt 只用已到达音频；不做塌缩重试（--retry 失效）')
    ap.add_argument('--window_sec', type=float, default=10.0,
                    help='--realtime 下说话人向量与源语音 prompt 共用的滑动窗口：每段用已到达音频的'
                         '最近 N 秒一起重算（两者同源）；<=0 = 首段取一次后整句固定（对照用）')
    ap.add_argument('--rt_serial', action='store_true',
                    help='--realtime 下退回单线程串行（thinker→talker→声码器→窗口刷新依次执行，对照用）；'
                         '默认三级流水：thinker / talker / 声码器各一线程，窗口刷新在后台提前算')
    ap.add_argument('--no_repeat_ngram_size', type=int, default=0,
                    help='禁止译文出现重复的 n-gram；0 = 不限制（默认）。会误伤「802.11a、802.11b」类合法重复')
    ap.add_argument('--max_consecutive_repeats', type=int, default=0,
                    help='某片段（1~8 token）已紧挨着重复这么多次时禁止再接一次，跨段累计；'
                         '0 = 不限制（默认）。整句模式实测推荐 3，流式模式尚未评测')
    add_source_prompt_args(ap)
    return ap.parse_args(argv)


def _check_realtime_args(args, decode):
    if not args.realtime:
        return
    if not decode:
        raise SystemExit('--realtime 需要声码器，不能与 --no_vocoder 同用')
    if args.retry:
        log(f'[infer] --realtime：忽略 --retry {args.retry}（实时场景不能看完整句再重来）')


def _run_item(model, tokenizer, ids, mel_fn, args, r, *, speaker, prompter, n_try):
    """跑一条样本（结果判定为塌缩时换 seed 重试）。返回 (res, 源音频 wav16)。"""
    wav16 = load_wav16(r['audio'], max_sec=args.max_audio_sec)
    sp, wav24 = None, None
    if prompter is not None:
        wav24 = load_wav24(r['audio'], max_sec=args.max_audio_sec)
        if not args.realtime:      # 实时模式在首次 WRITE 时用已到达音频现算
            sp = prompter(wav16, max_sec=args.prompt_sec, position=args.prompt_position,
                          wav24=wav24)
    res = None
    for k in range(n_try):
        torch.manual_seed(args.seed + k)
        res = stream_translate(
            model, tokenizer, ids, mel_fn, wav16, r.get('tgt_lang', 'en'),
            device=args.device, chunk_ms=args.chunk_ms, max_length=args.max_length,
            max_speech_tokens=args.max_speech_tokens, talker_top_k=args.talker_top_k,
            talker_top_p=args.talker_top_p, speaker=speaker, ode_steps=args.ode_steps,
            decode=not args.no_vocoder, cond_mode=args.cond_mode,
            seed=args.seed + k, thinker_cache=not args.no_thinker_cache,
            talker_graph=not args.no_talker_graph, thinker_graph=not args.no_thinker_graph,
            source_prompt=sp, realtime=args.realtime, prompter=prompter,
            prompt_sec=args.prompt_sec, prompt_position=args.prompt_position, wav24=wav24,
            window_sec=args.window_sec, rt_pipeline=not args.rt_serial,
            no_repeat_ngram_size=args.no_repeat_ngram_size,
            max_consecutive_repeats=args.max_consecutive_repeats)
        ok = collapse_ok(res)
        log_attempt(r['id'], args.seed + k, res, ok)
        if ok:
            break
    res['seed'] = args.seed + k
    res['retried'] = k
    return res, wav16


def _write_timeline_wavs(out_dir, rid, tl, wav16):
    """实时模式的时间轴试听文件，返回 timeline 路径。
    <id>.timeline.wav：译音摆在源音频时钟上（t=0 = 开始推流），保留读写时机的停顿；
    <id>.dual.wav：双声道试听，左 = 源音频，右 = 时间轴译音。"""
    import soundfile as sf
    import torchaudio
    tl_path = output_path(out_dir, rid, '.timeline.wav')
    sf.write(tl_path, tl, OUT_SR)
    src24 = torchaudio.functional.resample(
        torch.from_numpy(np.ascontiguousarray(wav16, dtype=np.float32)), SR, OUT_SR).numpy()
    n = max(src24.size, tl.size)
    dual = np.zeros((n, 2), dtype=np.float32)
    dual[:src24.size, 0] = src24
    dual[:tl.size, 1] = tl
    sf.write(output_path(out_dir, rid, '.dual.wav'), dual, OUT_SR)
    return tl_path


def _save_item_wav(args, rid, res, wav16):
    """把 res['wav'] 写成 <out_dir>/<id>.wav；res 里改记路径与时长（实时模式另存时间轴文件）。"""
    import soundfile as sf
    wav_path = output_path(args.out_dir, rid)
    wav_arr = np.asarray(res['wav'], dtype=np.float32)
    sf.write(wav_path, wav_arr, OUT_SR)
    res.pop('wav')
    # 记下路径与时长（与 infer_s2st 的字段一致，评测脚本按 wav / output_sec 取）
    res['wav'] = wav_path
    res['output_sec'] = round(wav_arr.size / OUT_SR, 2)
    tl = res.pop('wav_timeline', None)
    if tl is not None:
        res['wav_timeline'] = _write_timeline_wavs(args.out_dir, rid, tl, wav16)


def _log_result(rid, res):
    log(f'[infer] {rid}: 源 {res["source_sec"]}s → 译音 {res["speech_sec"]}s '
        f'（WRITE {res["n_write"]} / WAIT {res["n_wait"]}，fill {res["fill_rate"]}，'
        f'{res["wall_sec"]}s）| {res["text"][:200]}')
    if res.get('realtime'):
        log(f'[infer] {rid} 实时: 首包 {res.get("first_pcm_sec")}s，时间轴 {res.get("timeline_sec")}s'
            f'（EndOffset {res.get("end_offset_sec")}s），停顿 {res.get("n_stall")} 次 / '
            f'{res.get("stall_sec")}s，最大积压 {res.get("max_lag_sec")}s，'
            f'{"流水" if res.get("rt_pipeline") else "串行"}'
            f'（thinker 结束 {res.get("thinker_done_sec")}s，末块 PCM {res.get("last_pcm_sec")}s，'
            f'等窗口 {res.get("window_wait_sec")}s）')


def main(argv=None):
    args = parse_args(argv)
    torch.manual_seed(args.seed)
    os.makedirs(args.out_dir, exist_ok=True)
    model, tokenizer, ids, mel_fn, speaker, decode, _, prompter = setup_runtime(args)
    _check_realtime_args(args, decode)
    n_try = 1 if args.realtime else max(1, args.retry + 1)
    rows = load_rows(args)

    results = []
    summary = dict(model_dir=args.model_dir, chunk_ms=args.chunk_ms,
                   realtime=bool(args.realtime),
                   no_repeat_ngram_size=args.no_repeat_ngram_size,
                   max_consecutive_repeats=args.max_consecutive_repeats,
                   n=len(rows), completed=0, failed=0, stop={}, text_stop={})
    for r in rows:
        t0 = time.time()
        try:
            res, wav16 = _run_item(model, tokenizer, ids, mel_fn, args, r, speaker=speaker,
                                   prompter=prompter, n_try=n_try)
        except Exception as exc:                                   # pylint: disable=broad-except  # 单条失败记为 failed，不中断批量
            record_failure(r, exc, summary, results)
            continue
        res.update(id=r['id'], status='ok', tgt_lang=r.get('tgt_lang') or args.tgt_lang,
                   wall_sec=round(time.time() - t0, 1))
        results.append(res)
        summary['completed'] += 1
        summary['stop'][res['stop']] = summary['stop'].get(res['stop'], 0) + 1
        if res.get('wav') is not None:
            _save_item_wav(args, r['id'], res, wav16)
        _log_result(r['id'], res)

    write_outputs(args, results, summary)
    return 0


if __name__ == '__main__':
    sys.exit(main())
