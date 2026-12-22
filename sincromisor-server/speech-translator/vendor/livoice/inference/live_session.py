"""Live microphone driver for the official streaming loop in infer_streaming.stream_translate.

Each step is the same sequence: <|chunk|>, audio pads, optional <|src_end|>, then WAIT/WRITE.
Talker tokens enter one bounded acoustic session. Its output is available during a WRITE.
"""
from __future__ import annotations

from collections import Counter, deque
from functools import partial
import logging

import numpy as np
import torch
from transformers import DynamicCache

from inference.acoustic_window import RollingSourceReference, SlidingSpeechDecoder
from inference.target_script import foreign_script_counts

from model.base_model import MEL_FRAMES_PER_ADAPTER_FRAME, VoxtralStreamCache, VoxtralWaveformStream
from inference.infer_streaming import (
    CHUNK_MS,
    INSTRUCTION,
    LANG_NAME,
    MAX_TAIL_STEPS,
    MAX_TEXT_TOKENS,
    MS_PER_MEL_FRAME,
    NO_SPACE_LANGS,
    ThinkerRunner,
    _pick,
    sample_delta,
)
from model.model_si import TalkerStreamState

LOGGER = logging.getLogger(__name__)

# Voxtral encoder frames (50 Hz) after which RoPE positions are re-based: about 5.5 minutes.
VOXTRAL_REBASE_AT = 16384


def thinker_graph_lens(*chunk_mels):
    """Thinker forward lengths of a decision step, for CUDA Graph capture.

    1 = one translated token; N+1 = `<|chunk|>` + N audio frames (after a WRITE); N+2 = the pending WAIT
    as well (after a WAIT). N = chunk_mel // 8 adapter frames: 640 ms -> (1, 9, 10), 1920 ms -> (1, 25, 26).
    """
    lens = {1}
    for mel in chunk_mels:
        n = int(mel) // MEL_FRAMES_PER_ADAPTER_FRAME
        if n:
            lens.update((n + 1, n + 2))
    return tuple(sorted(lens))


class LiveSession:
    def __init__(self, model, tokenizer, stream_ids, tgt_lang, *, device, speaker=None,
                 chunk_ms=CHUNK_MS, ode_steps=5, talker_top_k=25, talker_top_p=0.8,
                 max_speech_tokens=750, max_text_tokens=MAX_TEXT_TOKENS,
                 max_tail_steps=MAX_TAIL_STEPS, write_threshold=None,
                 chunk_ms_after_write=None, prompter=None, acoustic_window_sec=10.,
                 on_text=None, on_pcm=None, pin_talker_sos=False, talker_keep_writes=None,
                 flush_write_tail=False, on_write_end=None, reset_talker_at_sentence_end=False,
                 on_trace=None, dual=False, dual_thinker=False, keep_source=True, on_source=None,
                 reference_window_sec=5., reference_prompt_sec=2., reference_refresh_sec=2.,
                 reference_embed_sec=None, anchor_sec=2.):
        """Host memory is bounded when the caller sinks the streams itself:
        `on_text(delta)` gets each new piece of translation (leading space included for spaced languages),
        `on_pcm(samples)` takes the output audio (otherwise it is buffered in `pcm_parts`), and
        `on_source(wav)` takes the pushed source audio (with `keep_source=False` it is not buffered).

        Voice following: the Flow prompt (tokens + mel) is the last `reference_prompt_sec` of speech and is
        refreshed at most every `reference_refresh_sec`; `reference_embed_sec` (default = prompt clip) lets the
        speaker embedding use a longer stretch; `anchor_sec` is how much already emitted mel joins the prompt
        once the acoustic window has slid (0 = none)."""
        if not keep_source and on_source is None:
            raise ValueError("keep_source=False needs an on_source sink")
        if reset_talker_at_sentence_end and (talker_keep_writes != 0 or not flush_write_tail):
            raise ValueError("sentence-end reset requires talker_keep_writes=0 and WRITE tail flushing")
        self.model = model
        self.tokenizer = tokenizer
        self.device = device
        self.reference = RollingSourceReference(
            speaker, prompter, window_sec=reference_window_sec, prompt_sec=reference_prompt_sec,
            refresh_sec=reference_refresh_sec, embed_sec=reference_embed_sec)
        self._new_decoder = partial(
            SlidingSpeechDecoder, model, context_sec=acoustic_window_sec, ode_steps=int(ode_steps),
            on_block=self._flow_block if on_trace else None, anchor_sec=anchor_sec)
        self.decoder = self._new_decoder()
        self._decoder_totals = Counter()
        self._max_slide_anchor = None
        self._awaiting_speech = False
        self.on_trace = on_trace
        self.decision_step = 0
        self.write_index = 0
        self.previous_talker_write = (0, None)
        self.total_codes = 0
        self.on_text = on_text
        self.keep_source = keep_source
        self.on_source = on_source
        self.on_pcm = on_pcm
        self.on_write_end = on_write_end
        self.flush_write_tail = flush_write_tail
        self.reset_talker_at_sentence_end = reset_talker_at_sentence_end
        self._sentence_reset_pending = False
        self.talker_top_k = int(talker_top_k)
        self.talker_top_p = float(talker_top_p)
        self.max_speech_tokens = int(max_speech_tokens)
        self.max_text_tokens = int(max_text_tokens)
        self.max_tail_steps = int(max_tail_steps)
        self.wait_id, self.write_id, self.chunk_id, self.src_end_id = (int(x) for x in stream_ids)
        self.audio_pad_id = int(model.config.audio_ids[0])
        self.eos_id = int(tokenizer.eos_token_id)
        self.ban_above = int(tokenizer.vocab_size)
        lang = (tgt_lang or "en").lower()
        self.target_language = lang
        self.space_lang = lang not in NO_SPACE_LANGS
        self.chunk_mel = max(1, int(chunk_ms // MS_PER_MEL_FRAME))
        self._initial_chunk_mel = self.chunk_mel
        # 与评测一致：首个 WRITE 之后换成大分块；write_threshold 是 P(WRITE) 阈值（None = argmax）
        self.after_mel = (max(1, int(chunk_ms_after_write // MS_PER_MEL_FRAME))
                          if chunk_ms_after_write else None)
        self.write_threshold = write_threshold
        emb = model.thinker.embed_tokens
        self.dtype = emb.weight.dtype

        def tok_emb(i):
            return emb(torch.tensor([[int(i)]], device=device))

        self._tok_emb = tok_emb
        prompt = tokenizer.encode(
            INSTRUCTION.format(tgt=LANG_NAME.get(lang, tgt_lang or "English")),
            add_special_tokens=False,
        )
        self._prompt_embed = emb(torch.tensor([prompt], device=device))
        self.embeds = [self._prompt_embed]
        self.dual_thinker = dual_thinker
        # Record the forward lengths this session actually produces (both chunk sizes).
        graph_lens = thinker_graph_lens(self.chunk_mel, *([self.after_mel] if self.after_mel else []))
        if dual_thinker:
            from .dual_thinker import DualThinkerRunner
            self.run = DualThinkerRunner(model, self.embeds, graph_lens=graph_lens)
        else:
            self.run = ThinkerRunner(model, self.embeds, use_cache=True, graph=True, ring=True,
                                     graph_lens=graph_lens)
        torch.manual_seed(0)
        self.talker = TalkerStreamState(model.talker, cuda_graph=True, ring=True, pin_sos=pin_talker_sos)
        # None selects the original ring. Zero selects a fresh state at each boundary.
        self.talker_history = None if talker_keep_writes is None else deque(maxlen=talker_keep_writes)
        self.dual = dual
        if dual:
            from .dual_kv import DualGraph
            self.talker.graph = DualGraph(model.talker, self.talker.graph,
                                          self.talker.dtype, self.talker.device)
        if self.run.static is None or self.talker.graph is None:
            raise RuntimeError("Continuous M3 inference requires both static GPU cache runners")
        self.wave = VoxtralWaveformStream(model.audio_processor)
        self.mel_pending = torch.zeros(128, 0)
        self.vcache = VoxtralStreamCache(bounded_cache=False, rebase_at=VOXTRAL_REBASE_AT)
        self.vcache.past_key_values = DynamicCache(config=model.audio_encoder.encoder.config)
        self.heard_frames = 0
        self.pieces: list[str] = []
        self.src_parts: list[np.ndarray] = []
        self.pcm_parts: list[np.ndarray] = []
        self.pending_source = np.empty(0, np.float32)
        self.acoustic_stats = {}
        self.src_done = False
        self.tail_steps = 0
        self.n_text = 0
        self.tail_tokens = 0
        self.live_sentence_ends = self.writes_after_sentence_end = 0
        self.first_sentence_end_sec = None
        self.first_eviction = {"thinker": None, "talker": None}
        self.writes_after_eviction = self.pcm_after_eviction = 0
        self.last_live_write_sec = self.last_live_pcm_sec = None
        self.stop = None
        self._closed = False

    @torch.inference_mode()
    def warmup(self):
        """Prime the initial prefill and decoder graphs in a disposable startup session."""
        talker = self.talker.graph
        graphs = talker.graphs if self.dual else (talker,)
        try:
            # Match the first real prompt-plus-audio prefill, which uses the eager FLA kernel.
            self.pending_source = np.zeros(self.chunk_mel * self.wave.hop_length, dtype=np.float32)
            mel = self.wave.feed(self.pending_source, finalize=True)
            self._feed_source_step(mel, is_last=False)
            self._thinker_forward()
            # Take a deterministic step on both Talker slots regardless of the Thinker decision.
            for graph in graphs:
                graph.prefill(self.talker.pending)
                graph.step(self.talker.pending)
        finally:
            self.run.static.reset()
            for graph in graphs:
                graph.reset()

    @property
    def text(self) -> str:
        return "".join(self.pieces).strip()

    def _observe_caches(self):
        for name, runner in (("thinker", self.run.static), ("talker", self.talker.graph)):
            if runner.pos > runner.max_len and self.first_eviction[name] is None:
                self.first_eviction[name] = self.reference.consumed / 16000

    def _both_full(self):
        return all(value is not None for value in self.first_eviction.values())

    def _prepare_talker_write(self, cond):
        graph = self.talker.graph
        reserve = cond.size(1) + self.max_speech_tokens
        has_room = graph.pos < 1024 and graph.pos + reserve <= graph.max_len
        if self.talker.last_stop_reason != "fill" or (has_room and not self._sentence_reset_pending):
            return
        self._sentence_reset_pending = False
        # Keep a contiguous suffix of complete WRITEs, with room for the next generation.
        budget = min(1023, graph.max_len - reserve)
        size = 1 + sum(c.size(1) + len(ids) for c, ids in self.talker_history)
        while self.talker_history and size > budget:
            c, ids = self.talker_history.popleft()
            size -= c.size(1) + len(ids)
        talker = self.model.talker
        self.talker = TalkerStreamState(talker, cuda_graph=True, max_len=graph.max_len,
                                      ring=True, pin_sos=graph.pin_sos)
        if self.talker_history:
            # Recreate the actual decoder inputs. fill is predicted, never fed back.
            prefix = [self.talker.pending]
            for c, ids in self.talker_history:
                prefix.append(c)
                if ids:
                    indices = torch.tensor(ids, dtype=torch.long, device=c.device)
                    prefix.append(talker.speech_embedding(indices).unsqueeze(0))
                    self.talker.decoded.extend(ids)
                self.talker.cond_consumed += c.size(1)
            graph.prefill(torch.cat(prefix, dim=1))
            self.talker.pending = None
            del self.talker.decoded[:-10]

    def _trace(self, kind, component, **details):
        if self.on_trace is not None:
            self.on_trace(dict(kind=kind, component=component, step=self.decision_step, write_id=self.write_index,
                               source_sec=self.reference.consumed / 16000, **details))

    def _kv_limits(self, component, before, graph):
        limit = graph.max_len
        if before < limit <= graph.pos:
            self._trace("KV_FULL", component, position=limit, capacity=limit)
        if graph.ring and before <= limit < graph.pos:
            self._trace("FIRST_OVERWRITE", component, position=limit + 1, capacity=limit)

    def _ring_summary(self, component, before, graph):
        count = graph.pos - max(before, graph.max_len)
        if graph.ring and count > 0:
            self._trace("RING", component, before=before, after=graph.pos,
                        count=count, capacity=graph.max_len)

    def _thinker_forward(self):
        graph = self.run.static
        before = graph.pos
        result = self.run()
        self._kv_limits("Thinker", before, graph)
        return result

    def _talker_tokens(self, tokens, graph):
        before = graph.pos
        for token in tokens:
            self._kv_limits("Talker", before, graph)
            before = graph.pos
            yield token
        # The final forward may predict fill without yielding a speech token.
        self._kv_limits("Talker", before, graph)

    def _flow_block(self, *, previous_size, previous_start, **block):
        self._trace("BLOCK", "Flow", **block)
        if previous_size < block["capacity"] == block["held"]:
            self._trace("WINDOW_FULL", "Flow", **block)
        if block["window_start"] > previous_start:
            self._trace("SLIDE", "Flow", previous_start=previous_start, **block)

    def _feed_source_step(self, mel_frames, is_last):
        """喂一步源音频：推进说话人参考窗口，追加 <|chunk|> + audio_pad×n（+ 源读完的 <|src_end|>，只发一次）。"""
        n_mel = int(mel_frames.size(-1))
        n_source = self.pending_source.size if is_last else min(n_mel * self.wave.hop_length, self.pending_source.size)
        self.reference.advance(self.pending_source[:n_source])
        self.pending_source = self.pending_source[n_source:]
        self.embeds.append(self._tok_emb(self.chunk_id))
        if n_mel > 0:
            mel = mel_frames.unsqueeze(0).to(self.device)
            feats, self.vcache = self.model.encode_audio_chunk(mel, cache=self.vcache)
            if feats.size(1) > 0:
                pad_ids = torch.full((1, int(feats.size(1))), self.audio_pad_id, device=self.device)
                filled = self.model.inject_audio_features(
                    pad_ids, self.model.thinker.embed_tokens(pad_ids), [feats[0]])
                self.embeds.append(filled.to(self.dtype))
        if is_last and not self.src_done:
            self.embeds.append(self._tok_emb(self.src_end_id))
            self.src_done = True

    def _decide(self, logits):
        """决策：只允许 <|wait|> / <|W|>（源读完后再加 eos），返回决策 token。"""
        allow = (self.wait_id, self.write_id, self.eos_id) if self.src_done else (self.wait_id, self.write_id)
        dec = _pick(logits, 1.0, 0.0, ban_above=self.ban_above, allow=allow)
        if self.write_threshold is not None and not self.src_done:
            # 源读完前用「写出的概率」决策，和 infer_streaming / 评测口径一致
            p_write = logits[[self.write_id, self.wait_id]].float().softmax(-1)[0].item()
            dec = self.write_id if p_write >= self.write_threshold else self.wait_id
        return dec

    def _step(self, mel_frames, *, is_last, emit):
        """One official source step. mel_frames is (128, T), T may be 0."""
        if self.stop is not None:
            return []
        self._feed_source_step(mel_frames, is_last)
        self.decision_step += 1
        thinker_start = self.run.static.pos
        logits, _out = self._thinker_forward()
        self._observe_caches()
        dec = self._decide(logits)
        if dec == self.write_id:
            self.write_index += 1
        if dec in (self.wait_id, self.write_id):
            self._trace("WRITE" if dec == self.write_id else "WAIT", "Thinker",
                        held=min(self.run.static.pos, self.run.static.max_len), capacity=self.run.static.max_len)
        texts = []
        if dec == self.eos_id:
            self._ring_summary("Thinker", thinker_start, self.run.static)
            self.stop = "eos"
            return texts
        self.embeds.append(self._tok_emb(dec))
        term = None
        if self.after_mel and dec == self.write_id:
            self.chunk_mel = self.after_mel
        if dec == self.write_id:
            texts, term = self._write_step(emit)
        self._close_step(dec, term, thinker_start)
        return texts

    def _write_step(self, emit):
        """WRITE 步：采一段译文增量，并用它的 thinker hidden 做 talker 条件合成语音。返回 (texts, term)。"""
        delta, _out, term = sample_delta(
                self.embeds, self._thinker_forward, self._tok_emb, _pick, self.chunk_id, self.eos_id, self.wait_id,
                ban_above=self.ban_above, temperature=1.0, top_p=0.0,
                max_tokens=self.max_text_tokens - (self.tail_tokens if self.src_done else 0))
        self.n_text += len(delta)
        if self.src_done:
            self.tail_tokens += len(delta)
        self._observe_caches()
        if not delta:
            pos = self.talker.graph.pos
            self._trace("SPEECH", "Talker", text="", codes=0, cond_len=0, initial_input_len=0,
                        first_q_len=None, forwards=0, single_q=0, q_total=0, mismatches=0,
                        before=pos, after=pos, held=min(pos, self.talker.graph.max_len),
                        capacity=self.talker.graph.max_len, stop_reason="no_text_delta",
                        code_start=self.total_codes, code_end=self.total_codes)
            return [], term
        cond, piece = self._translation_condition(delta, _out)
        self._synthesize(cond, piece, emit)
        return ([piece] if piece else []), term

    def _translation_condition(self, delta, out):
        """由本步译文增量构造 talker 条件和可见文本片段。返回 (cond, piece)；去掉空白后没有文本时 piece 为 ''。"""
        piece = self.tokenizer.decode(delta, skip_special_tokens=True).strip()
        counts = foreign_script_counts(piece, self.target_language)
        if counts:
            LOGGER.warning("TARGET_SCRIPT_MISMATCH step=%d write_id=%d target_lang=%s foreign_scripts=%s",
                           self.decision_step, self.write_index, self.target_language, counts)
            self._trace("TARGET_SCRIPT_MISMATCH", "Thinker", target_lang=self.target_language,
                        foreign_scripts=counts)
        hidden = out.last_hidden_state
        am = torch.zeros((1, hidden.size(1)), dtype=torch.long, device=self.device)
        am[0, -len(delta):] = 1
        cond_h, lens = self.model.gather_answer_hidden(self.model.pick_bridge_hidden(out), am)
        cond_h = cond_h[:, :int(lens[0])]
        cond = self.model.build_stream_talker_condition(
            cond_h, torch.tensor([delta], device=self.device))
        if piece:
            if self.pieces and self.space_lang:
                piece = " " + piece
            self.pieces.append(piece)
            if not self.src_done:
                self.last_live_write_sec = self.reference.consumed / 16000
                self.writes_after_sentence_end += int(self.live_sentence_ends > 0)
                self.writes_after_eviction += int(self._both_full())
            if self.on_text is not None:
                self.on_text(piece)
            self._trace("text_delta", "Thinker", text=piece)
        return cond, piece

    def _synthesize(self, cond, piece, emit):
        """一次 WRITE 的语音合成：准备 talker 写入状态，自回归生成 speech token（边生成边送声码器），再记录与收尾。"""
        talker_start, oldest, prior_id, trace_start = self._begin_talker_write(cond)
        decoded_start, inputs, counts, sampling, record_sampling = self._run_talker(cond, emit)
        graph = self.talker.graph
        code_start = self.total_codes
        codes = len(self.talker.decoded) - decoded_start
        self.total_codes += codes
        if record_sampling:
            counts.update(record_sampling(self.write_index, piece, self.reference.consumed / 16000,
                                          cond.to(self.talker.dtype), sampling, self.talker.last_stop_reason,
                                          self.model.talker.fill_token, talker_start, graph.pos,
                                          self.talker_top_k, self.talker_top_p))
        self._trace("SPEECH", "Talker", text=piece, codes=codes, cond_len=cond.size(1),
                    initial_input_len=inputs, before=talker_start, after=graph.pos,
                    visible_start=oldest, previous_write=prior_id, pin_sos=True,
                    held=min(graph.pos, graph.max_len), capacity=graph.max_len,
                    stop_reason=self.talker.last_stop_reason, code_start=code_start,
                    code_end=self.total_codes, **counts)
        self._ring_summary("Talker", talker_start, graph)
        if self.flush_write_tail and self.talker.last_stop_reason == "fill":
            self.decoder.flush_write(emit)
            if self.reset_talker_at_sentence_end:
                ending = piece.rstrip().rstrip("\"'”’»）)]」』").rstrip()
                self._sentence_reset_pending = ending.endswith((".", "?", "!", "。", "？", "！"))
        if self.on_write_end is not None:
            self.on_write_end(piece)
        if self.talker_history is not None and self.talker_history.maxlen:
            if self.talker.last_stop_reason == "fill":
                self.talker_history.append((cond.detach().clone(), self.talker.decoded[decoded_start:]))
            else:
                self.talker_history.clear()
        self._observe_caches()
        # RAS only consults the most recent win_size=10 speech tokens.
        del self.talker.decoded[:-10]
        if self.dual:
            self.talker.graph.finish_write(self.talker.last_stop_reason)
            for event in self.talker.graph.traces[trace_start:]:
                kind = "STANDBY" if event["action"] == "start" else "SWITCH"
                self._trace(kind, "Talker", **event)

    def _begin_talker_write(self, cond):
        """一次 WRITE 开始前的 talker 状态准备。返回 (talker_start, oldest, prior_id, trace_start)。"""
        if self.talker_history is not None:
            previous = self.talker
            old_pos = previous.graph.pos
            self._prepare_talker_write(cond)
            if previous is not self.talker:
                retained = self.talker.graph.pos
                self._trace("COMPACT" if retained else "SWITCH", "Talker", before=old_pos, after=retained)
        talker_start = self.talker.graph.pos
        oldest, prior_id = self.previous_talker_write
        trace_start = None
        if self.dual:
            oldest, prior_id = 0, None
            self.talker.graph.write = self.write_index
            trace_start = len(self.talker.graph.traces)
        else:
            self.talker.graph.visible_start.fill_(oldest)
        self.previous_talker_write = (talker_start, self.write_index)
        return talker_start, oldest, prior_id, trace_start

    def _run_talker(self, cond, emit):
        """自回归生成本段 speech token，边生成边送声码器，并统计每次前向的 KV 位置。

        返回 (decoded_start, initial_input_len, counts, sampling, record_sampling)。
        """
        decoded_start = len(self.talker.decoded)
        tokens = self.model.talker.stream_generate(
            self.talker, cond_chunk=cond, max_speech_tokens=self.max_speech_tokens,
            top_k=self.talker_top_k, top_p=self.talker_top_p)
        graph = self.talker.graph
        if self.on_trace is not None:
            tokens = self._talker_tokens(tokens, graph)
        inputs = cond.size(1) + (self.talker.pending.size(1) if self.talker.pending is not None else 0)
        counts = dict(first_q_len=None, forwards=0, single_q=0, q_total=0, mismatches=0)

        def observe(method, q_len, before, after):
            if counts["forwards"] == 0:
                counts["first_q_len"] = q_len
            counts["forwards"] += 1
            counts["single_q"] += int(q_len == 1)
            counts["q_total"] += q_len
            if after - before != q_len:
                counts["mismatches"] += 1
                self._trace("KV_MISMATCH", "Talker", method=method, q_len=q_len,
                            forward_index=counts["forwards"], before=before, after=after)

        record_sampling = getattr(self, "record_sampling", None)
        sampling = [] if record_sampling else None
        self.talker.sampling_trace = sampling
        graph.on_advance = observe
        try:
            self.decoder.feed(tokens, self.reference.for_write(), emit)
        finally:
            self.talker.sampling_trace = None
            graph.on_advance = None
        return decoded_start, inputs, counts, sampling, record_sampling

    def _close_step(self, dec, term, thinker_start):
        """一步结束后的处理：Thinker 侧的缓存回收与双 Thinker 交接，然后判断是否停止。"""
        self._ring_summary("Thinker", thinker_start, self.run.static)
        if self.dual_thinker:
            events = self.run.static.traces
            first_new = len(events)
            self.run.discard_consumed_inputs(sentence_end=term == self.eos_id)
            for event in events[first_new:]:
                event.setdefault("write", self.write_index)       # the web trace view labels by WRITE
                self._trace("STANDBY" if event["action"] == "start" else "SWITCH", "Thinker", **event)
        else:
            self.run.discard_consumed_inputs()
        self._update_stop(dec, term)

    def _update_stop(self, dec, term):
        """按本步的决策与译文终止符更新会话状态（句子计数 / 尾步计数），必要时置 stop。"""
        if term == self.eos_id:
            if self.src_done:
                self.stop = "eos"
            else:
                self.live_sentence_ends += 1
                if self.first_sentence_end_sec is None:
                    self.first_sentence_end_sec = self.reference.consumed / 16000
        elif self.src_done and dec == self.wait_id:
            self.stop = "eos"
        elif self.src_done:
            self.tail_steps += 1
            if self.tail_steps > self.max_tail_steps:
                self.stop = "tail_cap"
        if self.src_done and self.tail_tokens >= self.max_text_tokens:
            self.stop = "tail_token_cap"

    def _drain(self, finalize):
        texts, pcm = [], []

        def emit(chunk):
            audio = chunk.detach().float().cpu().numpy().reshape(-1)
            if audio.size:
                self._observe_caches()
                if not self.src_done:
                    self.last_live_pcm_sec = self.reference.consumed / 16000
                    if self._both_full():
                        self.pcm_after_eviction += audio.size
                if self.on_pcm is not None:
                    self.on_pcm(audio)
                else:
                    pcm.append(audio)
                    self.pcm_parts.append(audio)

        while self.stop is None:
            n = int(self.mel_pending.size(-1))
            if n >= self.chunk_mel:
                take = self.chunk_mel
                rest = n - take
                is_last = bool(finalize and rest == 0)
                chunk = self.mel_pending[:, :take]
                self.mel_pending = self.mel_pending[:, take:]
            elif finalize:
                chunk = self.mel_pending
                self.mel_pending = torch.zeros(128, 0)
                is_last = True
            else:
                break
            self.heard_frames += int(chunk.size(-1))
            texts.extend(self._step(chunk, is_last=is_last, emit=emit))
            if is_last:
                while self.stop is None:
                    texts.extend(self._step(chunk[:, :0], is_last=False, emit=emit))
                break
        if finalize:
            self.decoder.finish(emit)
        return texts, pcm

    @torch.inference_mode()
    def push(self, wav):
        if self._closed:
            raise RuntimeError("live session is closed")
        wav = np.asarray(wav, dtype=np.float32).reshape(-1)
        if wav.size:
            self._awaiting_speech = False
            if self.on_source is not None:
                self.on_source(wav)
            if self.keep_source:
                self.src_parts.append(wav)
        if self.stop is not None:
            return [], []
        if wav.size:
            self.pending_source = np.concatenate((self.pending_source, wav))
        mel = self.wave.feed(wav, finalize=False)
        if mel.numel():
            self.mel_pending = torch.cat([self.mel_pending, mel.cpu()], dim=-1)
        return self._drain(False)

    def _record_decoder(self):
        decoder = self.decoder
        self._decoder_totals.update(
            speech_tokens=decoder.committed, pcm_samples=decoder.hift.total_samples,
            blocks=decoder.blocks, flow_slides=decoder.slides, hift_crops=decoder.hift.crops,
            applied_references=decoder.reference_updates)
        if decoder.max_slide_anchor_tokens is not None:
            self._max_slide_anchor = max(self._max_slide_anchor or 0, decoder.max_slide_anchor_tokens)

    @torch.inference_mode()
    def reset_after_silence(self):
        """Start a fresh utterance without EOS, retaining subtitles and the speaker reference."""
        if self._closed:
            raise RuntimeError("live session is closed")

        # Keep the input clock, but never use the unused tail as a new voice prompt.
        self.reference.consumed += self.pending_source.size
        self.reference.audio = np.empty(0, np.float32)
        self.pending_source = np.empty(0, np.float32)
        self.wave.reset()
        self.vcache.reset()
        self.vcache.past_key_values = DynamicCache(config=self.model.audio_encoder.encoder.config)
        self.mel_pending = torch.zeros(128, 0)
        self.chunk_mel = self._initial_chunk_mel

        # Clear both lanes in place so the captured CUDA graphs remain valid.
        self.run.static.reset()
        self.embeds[:] = [self._prompt_embed]
        self.run.cache, self.run.fed, self.run.last = None, 0, None
        self.run.hidden.clear()
        graph = self.talker.graph
        graph.reset()
        self.talker = TalkerStreamState(self.model.talker, ring=True, pin_sos=graph.pin_sos)
        self.talker.graph = graph
        self.previous_talker_write = (0, None)
        if self.talker_history is not None:
            self.talker_history.clear()
        self._sentence_reset_pending = False

        # Discard target tokens, mel and HiFT phase, reusing only the source conditioning.
        self._record_decoder()
        old = self.decoder
        self.decoder = self._new_decoder()
        self.decoder.reference, self.decoder.inputs = old.reference, old.inputs
        self.src_done = False
        self.stop = None
        self.tail_steps = self.tail_tokens = 0
        self._awaiting_speech = True
        self._trace("SILENCE_RESET", "Session")

    @torch.inference_mode()
    def finish(self):
        if self._closed:
            return [], []
        if self._awaiting_speech:
            # EOS during standby must not ask the model to translate an empty utterance.
            texts, pcm = [], []
            self.stop = "eos"
        else:
            mel = self.wave.feed(np.zeros(0, dtype=np.float32), finalize=True)
            if mel.numel():
                self.mel_pending = torch.cat([self.mel_pending, mel.cpu()], dim=-1)
            texts, pcm = self._drain(True)
        if self.stop is None:
            self.stop = "closed"
        self.final_wav = np.concatenate(self.pcm_parts) if self.pcm_parts else np.empty(0, np.float32)
        last_ref = self.decoder.reference
        self._record_decoder()
        self.acoustic_stats = dict(
            **self._decoder_totals, max_slide_anchor_tokens=self._max_slide_anchor,
            source_updates=self.reference.updates,
            source_consumed_sec=self.reference.consumed / 16000,
            last_reference_end_sec=last_ref.end_sample / 16000 if last_ref else None)
        self.stream_stats = {}
        for name, runner in (("thinker", self.run.static), ("talker", self.talker.graph)):
            self.stream_stats[name] = dict(capacity=runner.max_len, positions=runner.pos,
                resident=min(runner.pos, runner.max_len), overwritten=max(0, runner.pos - runner.max_len),
                first_overwrite_source_sec=self.first_eviction[name])
        if self.dual:
            self.stream_stats["dual_events"] = list(self.talker.graph.traces)
        if self.dual_thinker:
            self.stream_stats["thinker_dual_events"] = list(self.run.static.traces)
        self.stream_stats.update(live_sentence_ends=self.live_sentence_ends,
            first_sentence_end_source_sec=self.first_sentence_end_sec,
            live_writes_after_sentence_end=self.writes_after_sentence_end,
            live_writes_after_both_overwrite=self.writes_after_eviction,
            live_pcm_samples_after_both_overwrite=self.pcm_after_eviction,
            last_live_write_source_sec=self.last_live_write_sec,
            last_live_pcm_source_sec=self.last_live_pcm_sec, text_tokens=self.n_text)
        self.close()
        return texts, pcm

    def close(self):
        """Release the session state without generating any further audio."""
        if not self._closed:
            self._closed = True
            self._release()

    def source_wav(self):
        if not self.keep_source:
            raise RuntimeError("source audio was sunk through on_source, not buffered")
        if not self.src_parts:
            return np.zeros(0, dtype=np.float32)
        return np.concatenate(self.src_parts)

    def _release(self):
        if self.talker_history is not None:
            self.talker_history.clear()
        self.embeds.clear()
        self._prompt_embed = self._new_decoder = None
        self.run.hidden.clear()
        self.run.cache = None
        self.run.static = None
        self.vcache = None
        self.decoder = None
        self.pending_source = np.empty(0, np.float32)
        self.talker.past_key_values = None
        self.mel_pending = torch.zeros(128, 0)


def translate_file(model, tokenizer, ids, processor, source, language, args, *,
                   speaker=None, prompter=None, write_threshold=None, on_event=None):
    """Adapt the live session to the existing dynchunk CLI result and PCM events."""
    import time

    if not source.size:
        raise ValueError("empty source audio")
    model.audio_processor = processor
    steps, pcm = [], []
    speech_writes = fill_count = 0
    offset = 0
    source_sec = 0.0
    input_wait = 0.0
    compute = 0.0
    origin = time.perf_counter()

    def publish_trace(event):
        nonlocal source_sec, speech_writes, fill_count
        source_sec = event['source_sec']
        if event['kind'] in ('WAIT', 'WRITE'):
            action = event['kind'].lower()
            steps.append(dict(step=event['step'], decision=action, source_end_ms=source_sec * 1000))
            if on_event:
                on_event(dict(event, type='decision', action=action, elapsed_sec=time.perf_counter()-origin))
        elif event['kind'] == 'SPEECH':
            speech_writes += 1
            fill_count += event.get('stop_reason') == 'fill'
        elif on_event:
            on_event(dict(event, type='trace', elapsed_sec=time.perf_counter()-origin))

    def publish_text(delta):
        if on_event and delta:
            on_event(dict(type='text', text=delta, source_sec=source_sec,
                          elapsed_sec=time.perf_counter()-origin))

    def publish_pcm(samples):
        nonlocal offset
        pcm.append(samples)
        if on_event:
            on_event(dict(type='pcm', pcm=samples, sample_offset=offset, sample_rate=24000,
                          source_sec=source_sec, elapsed_sec=time.perf_counter()-origin))
        offset += samples.size

    session = LiveSession(
        model, tokenizer, ids, language, device=args.device, speaker=speaker, prompter=prompter,
        chunk_ms=args.chunk_ms, chunk_ms_after_write=args.chunk_ms_after_write,
        ode_steps=args.ode_steps, max_speech_tokens=args.max_speech_tokens,
        max_text_tokens=args.max_text_tokens, max_tail_steps=args.max_tail_steps,
        talker_top_k=args.talker_top_k, talker_top_p=args.talker_top_p,
        write_threshold=write_threshold, pin_talker_sos=True, flush_write_tail=True,
        on_trace=publish_trace, on_text=publish_text, on_pcm=publish_pcm, dual=True,
        dual_thinker=not getattr(args, 'no_dual_thinker', False),
        reference_window_sec=getattr(args, 'reference_window_sec', 5.),
        reference_prompt_sec=getattr(args, 'stream_prompt_sec', 2.),
        reference_refresh_sec=getattr(args, 'reference_refresh_sec', 2.),
        reference_embed_sec=getattr(args, 'reference_embed_sec', None),
        anchor_sec=getattr(args, 'acoustic_anchor_sec', 2.),
        keep_source=False, on_source=lambda wav: None)   # `source` is already held by the caller
    torch.manual_seed(args.seed)
    origin = time.perf_counter()
    try:
        for start in range(0, source.size, 1600):
            end = min(start + 1600, source.size)
            delay = origin + end / 16000 - time.perf_counter()
            if args.input_pacing == 'realtime' and delay > 0:
                started = time.perf_counter()
                time.sleep(delay)
                input_wait += time.perf_counter() - started
            started = time.perf_counter()
            session.push(source[start:end])
            compute += time.perf_counter() - started
        started = time.perf_counter()
        session.finish()
        compute += time.perf_counter() - started
    finally:
        session.close()
    return dict(
        text=session.text, wav=np.concatenate(pcm) if pcm else np.empty(0, np.float32),
        source_sec=source.size / 16000, speech_sec=offset / 24000,
        n_write=sum(s['decision'] == 'write' for s in steps),
        n_wait=sum(s['decision'] == 'wait' for s in steps),
        stop=session.stop, steps=steps, fill_rate=fill_count / speech_writes if speech_writes else 0,
        compute_sec=compute, input_wait_sec=input_wait, input_pacing=args.input_pacing,
        acoustic=session.acoustic_stats, stream=session.stream_stats, streaming_engine='dual-kv')
