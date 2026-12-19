"""Two independent Thinker caches with a sentence-end-first handoff.

One cache serves the stream. Once it is deep enough, a standby cache is started from the instruction
prompt and then receives every embedding the active cache consumes. When the active cache is nearly
full, the standby (instruction + the most recent stretch of the stream) takes over and the old cache is
cleared. The full-attention KV and the linear-attention recurrent state are both rebuilt this way, so
the prompt never rolls out of the ring and the recurrent state stops accumulating forever.

Both the start and the switch prefer a sentence end (`<|eos|>` inside a WRITE), so the new context begins
and ends on a sentence boundary. A hard threshold forces the move at the next step boundary if no
sentence end shows up. Handoffs only happen between decision steps, never inside a WRITE.
"""
from __future__ import annotations

import torch

from inference.infer_streaming import ThinkerRunner, thinker_static_runner

# Positions for the default 2048-slot cache. 320 slots stay free at the hard switch: a step is at most
# 10 input tokens plus MAX_TEXT_TOKENS (256) of translation.
START_SOFT, START_HARD = 768, 1024
SWITCH_SOFT, SWITCH_HARD = 1280, 1728
MIN_CONTEXT = 256


class DualStatic:
    """Facade over two `Qwen3_5StaticRunner`s. Reads and calls go to the active one."""

    def __init__(self, first, second, *, prompt, start_soft=START_SOFT, start_hard=START_HARD,
                 switch_soft=SWITCH_SOFT, switch_hard=SWITCH_HARD, min_context=MIN_CONTEXT):
        if first is second:
            raise ValueError("the two thinker caches must be distinct")
        if (not 0 < start_soft <= start_hard < switch_hard <= first.max_len
                or not start_soft < switch_soft <= switch_hard):
            raise ValueError(f"bad handoff thresholds: start {start_soft}/{start_hard}, "
                             f"switch {switch_soft}/{switch_hard}, capacity {first.max_len}")
        self.runners = (first, second)
        self.primary = 0
        self.prompt = prompt
        self.prompt_len = int(prompt.size(1))
        self.start_soft, self.start_hard = int(start_soft), int(start_hard)
        self.switch_soft, self.switch_hard = int(switch_soft), int(switch_hard)
        self.min_context = int(min_context)
        self.traces: list[dict] = []
        self.reset()

    @property
    def active(self):
        return self.runners[self.primary]

    @property
    def other(self):
        return self.runners[1 - self.primary]

    @property
    def pos(self):
        return self.active.pos

    @property
    def max_len(self):
        return self.active.max_len

    @property
    def ring(self):
        return self.active.ring

    @property
    def standby(self):
        return self.other.pos > 0

    def reset(self):
        for r in self.runners:
            r.reset()
        self.primary = 0
        self.traces.clear()

    def __call__(self, x):
        return self.active(x)

    def advance(self, consumed, sentence_end):
        """Call once after each decision step. `consumed` = embeddings the active cache took this step
        (needed only while a standby exists)."""
        if self.standby:
            if consumed is not None and consumed.size(1):
                self.other(consumed)
            reason = self._switch_reason(sentence_end)
            if reason:
                self._switch(reason, sentence_end)
        else:
            reason = self._start_reason(sentence_end)
            if reason:
                self._start(reason, sentence_end)

    def _start_reason(self, sentence_end):
        if self.pos >= self.start_hard:
            return "hard"
        if sentence_end and self.pos >= self.start_soft:
            return "sentence_end"
        return None

    def _switch_reason(self, sentence_end):
        if self.pos >= self.switch_hard:
            return "hard"
        if sentence_end and self.pos >= self.switch_soft \
                and self.other.pos - self.prompt_len >= self.min_context:
            return "sentence_end"
        return None

    def _start(self, reason, sentence_end):
        self.other.reset()
        self.other(self.prompt)
        self.traces.append(dict(action="start", reason=reason, sentence_end=bool(sentence_end),
                                primary="AB"[self.primary], at=self.pos, standby="AB"[1 - self.primary]))

    def _switch(self, reason, sentence_end):
        self.traces.append(dict(action="switch", reason=reason, sentence_end=bool(sentence_end),
                                primary="AB"[self.primary], at=self.pos, standby="AB"[1 - self.primary],
                                incoming=self.other.pos))
        self.active.reset()
        self.primary = 1 - self.primary


class DualThinkerRunner(ThinkerRunner):
    """`ThinkerRunner` whose static cache is a `DualStatic`. Needs CUDA Qwen3.5 (static ring runners)."""

    def __init__(self, model, embeds, *, graph_lens=None, **limits):
        super().__init__(model, embeds, use_cache=True, graph=True, ring=True, graph_lens=graph_lens)
        if self.static is None:
            raise RuntimeError("dual thinker requires the static ring runner")
        extra = {} if graph_lens is None else dict(graph_lens=graph_lens)
        second = thinker_static_runner(model, max_len=self.static.max_len, ring=True, slot=1, **extra)
        if second is None:
            raise RuntimeError("dual thinker requires a second static ring runner")
        self.static = DualStatic(self.static, second, prompt=embeds[0], **limits)

    def discard_consumed_inputs(self, sentence_end=False):
        """End of a decision step: drop used inputs, feed them to the standby, then maybe hand off."""
        dual = self.static
        consumed = torch.cat(self.embeds[:self.fed], dim=1) if dual.standby and self.fed else None
        super().discard_consumed_inputs()
        dual.advance(consumed, sentence_end)
