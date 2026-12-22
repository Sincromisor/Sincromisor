"""Source conditioning and bounded token-to-PCM decoding for the M3 live session."""
from dataclasses import dataclass
import math

import numpy as np
import torch

from inference.hift_stream import BoundedCausalHiFT


@dataclass(eq=False)
class VoiceReference:
    start_sample: int
    end_sample: int
    embedding: object
    tokens: object = None
    mel: object = None

    @property
    def token_count(self):
        return 0 if self.tokens is None else len(self.tokens)


class RollingSourceReference:
    """Advance on consumed 16 kHz samples. Poll once per WRITE.

    `embed_sec` (optional, > prompt_sec): compute the speaker embedding from the voiced frames of the last
    `embed_sec` seconds instead of from the (short) prompt clip. CAM++ on a 2 s clip is noisy: same speaker, adjacent
    2 s clips only reach cosine ~0.66, 5 s clips ~0.81. The prompt tokens/mel keep the short clip so they still
    follow the most recent speech. A longer embedding window also averages over a speaker change, so it reacts
    to a new speaker after about `embed_sec` seconds."""

    def __init__(self, speaker, prompter, *, window_sec=5., prompt_sec=2., refresh_sec=2., embed_sec=None):
        if not 0.4 <= prompt_sec <= window_sec or refresh_sec <= 0:
            raise ValueError("require 0.4 <= prompt_sec <= window_sec and positive refresh_sec")
        if embed_sec is not None and not prompt_sec <= embed_sec <= window_sec:
            raise ValueError("require prompt_sec <= embed_sec <= window_sec")
        self.speaker, self.prompter = speaker, prompter
        self.capacity = round(window_sec * 16000)
        self.prompt_samples = round(prompt_sec * 16000)
        self.refresh_samples = round(refresh_sec * 16000)
        self.embed_samples = round(embed_sec * 16000) if embed_sec is not None else 0
        self.audio = np.empty(0, dtype=np.float32)
        self.consumed = self.updates = 0
        self.last_update = None
        self.current = None

    def advance(self, samples):
        if samples.size:
            self.consumed += samples.size
            self.audio = np.concatenate((self.audio, samples[-self.capacity:]))[-self.capacity:].copy()

    def _embedding_clip(self, frames, voiced, skip, end, clip):
        """Voiced frames of the last `embed_samples` ending at `end`; never shorter than the prompt clip."""
        lo = end - self.embed_samples
        keep = voiced[(skip + (voiced + 1) * frames.shape[1]) > lo]
        longer = np.concatenate([frames[i] for i in keep]) if keep.size else clip
        return longer if longer.size > clip.size else clip

    def for_write(self):
        if self.speaker is None and self.prompter is None:
            return None
        if self.last_update is not None and self.consumed - self.last_update < self.refresh_samples:
            return self.current
        # Use the most recent speech interval; leave the enrolled voice alone during silence.
        frame = 320
        skip = self.audio.size % frame
        frames = self.audio[skip:].reshape(-1, frame)
        if len(frames) < 20:
            return self.current
        rms = np.sqrt(np.mean(frames * frames, axis=1))
        voiced = np.flatnonzero(rms > max(0.001, 0.035 * float(rms.max())))
        if not voiced.size or (self.current is not None and len(frames) - 1 - voiced[-1] > 15):
            return self.current
        gaps = np.flatnonzero(np.diff(voiced) > 15)
        first = voiced[gaps[-1] + 1] if gaps.size else voiced[0]
        end = int(skip + (voiced[-1] + 1) * frame)
        start = max(int(skip + first * frame), end - self.prompt_samples)
        base = self.consumed - self.audio.size
        if end - start < 6400 or (self.current is not None and base + end <= self.current.end_sample):
            return self.current
        clip = self.audio[start:end]
        embed_clip = self._embedding_clip(frames, voiced, skip, end, clip) if self.embed_samples else clip
        embedding = self.speaker(embed_clip) if self.speaker is not None else None
        tokens, mel = (self.prompter(clip, max_sec=self.prompt_samples / 16000, position="tail")
                       if self.prompter is not None else (None, None))
        self.current = VoiceReference(base + start, base + end, embedding, tokens, mel)
        self.last_update = self.consumed
        self.updates += 1
        return self.current


class SlidingSpeechDecoder:
    """Retain a moving target prefix. Emit each committed hop and finalize only at EOS.

    `anchor_sec`: once the window has slid, the oldest `anchor_sec` of the retained, already emitted mel is appended
    to the Flow prompt as a real prefix. 0 disables it (the prompt is then the source reference only)."""

    def __init__(self, model, *, context_sec=10., ode_steps=5, on_block=None, anchor_sec=2.):
        if not math.isfinite(context_sec) or context_sec < 2:
            raise ValueError("acoustic left context must be at least 2 seconds")
        if not math.isfinite(anchor_sec) or anchor_sec < 0:
            raise ValueError("anchor_sec must be finite and nonnegative")
        self.model = model
        self.flow, hift = model.speech_decoder
        self.device = next(self.flow.parameters()).device
        self.ratio = int(self.flow.token_mel_ratio)
        self.lookahead = int(self.flow.pre_lookahead_len)
        self.base_hop = model.STREAM_TOKEN_HOP_LEN
        self.hop = self.base_hop
        token_rate = hift.sampling_rate / (model.STREAM_SAMPLES_PER_MEL * self.ratio)
        self.on_block = on_block
        self.capacity = round(context_sec * token_rate)
        self.anchor_tokens = round(anchor_sec * token_rate)
        self.ode_steps = ode_steps
        self.hift = BoundedCausalHiFT(hift, context_sec=context_sec, rolling=True)
        self.history = []
        self.mel = torch.empty(1, 80, 0, device=self.device)
        self.pending = []
        self.origin = None
        self.reference = self.inputs = None
        self.window_start = 0
        self.committed = self.blocks = self.slides = self.reference_updates = 0
        self.max_slide_anchor_tokens = None
        self.closed = False

    def _left_length(self, ref_tokens):
        # Keep the trained 25-token chunk grid at the same absolute target positions,
        # including when a new source prompt has a different encoded length.
        left = len(self.history)
        trim = (ref_tokens + left - self.origin - self.committed) % self.base_hop
        return max(0, left - trim)

    def _block_size(self):
        ref = self.pending[0][1]
        ref_tokens = ref.token_count if ref is not None else 0
        pad = -(ref_tokens + self._left_length(ref_tokens)) % self.base_hop
        size = self.hop + pad
        # Apply a newer voice at the earliest complete trained block, even when
        # the normal synthesis hop has grown to 50 or 100 tokens.
        for i, (_, other) in enumerate(self.pending):
            if other is not ref:
                units = max(1, math.ceil((i - pad) / self.base_hop))
                size = min(size, units * self.base_hop + pad)
                break
        return size

    def _decode(self, count, final, *, write_end=False):
        ref = self.pending[0][1]
        if self.inputs is None or ref is not self.reference:
            self.inputs = self.model._prep_decode_inputs(
                ref.embedding if ref else None, ref.tokens if ref else None,
                ref.mel if ref else None, self.device, self.ratio)
            self.reference = ref
            self.reference_updates += int(ref is not None)
        prompt, features, embedding = self.inputs
        ref_tokens = prompt.size(1)
        left = self._left_length(ref_tokens)
        start = self.committed - left
        history = self.history[-left:] if left else []
        left_mel = self.mel[..., -left * self.ratio:] if left else self.mel[..., :0]
        # The oldest portion of the retained target context anchors the cropped
        # Flow prefix with its actual, previously committed mel.
        anchor = min(self.anchor_tokens, left) if start else 0
        if anchor:
            prompt = torch.cat((prompt, prompt.new_tensor([history[:anchor]])), dim=1)
            features = torch.cat((features, left_mel[..., :anchor * self.ratio].transpose(1, 2)), dim=1)
        n_input = count if final or write_end else count + self.lookahead
        new_tokens = [token for token, _ in self.pending[:n_input]]
        targets = prompt.new_tensor([history[anchor:] + new_tokens])

        cfm = self.flow.decoder
        table = cfm.rand_noise
        offset = ((self.origin + start - ref_tokens) * self.ratio) % table.size(-1)
        length = (prompt.size(1) + targets.size(1)) * self.ratio
        # M3's CFM reads its fixed noise table starting at zero. Present the
        # matching absolute slice for this window, then restore the shared model.
        if offset + length <= table.size(-1):
            noise = table[..., offset:offset + length]
        else:
            indices = (torch.arange(length, device=table.device) + offset) % table.size(-1)
            noise = table.index_select(-1, indices)
        self.model._set_ode_steps(self.flow, self.ode_steps)
        cfm.rand_noise = noise
        try:
            mel = self.model._flow_infer(
                self.flow, targets, targets.new_tensor([targets.size(1)]),
                prompt, prompt.new_tensor([prompt.size(1)]),
                features, prompt.new_tensor([features.size(1)]), embedding,
                streaming=not final, finalize=final or write_end)
        finally:
            cfm.rand_noise = table
        begin = (left - anchor) * self.ratio
        new_mel = mel[..., begin:begin + count * self.ratio]
        if new_mel.size(-1) != count * self.ratio:
            raise RuntimeError("Flow returned fewer mel frames than the committed tokens require")
        pcm = self.hift.feed(new_mel, finalize=final, flush_tail=write_end)
        previous_size = len(self.history)
        previous_start = self.window_start
        self.history = (history + new_tokens[:count])[-self.capacity:]
        self.mel = torch.cat((left_mel, new_mel), -1)[..., -self.capacity * self.ratio:].clone()
        del self.pending[:count]
        self.committed += count
        self.blocks += 1
        if start > previous_start:
            self.slides += 1
            self.max_slide_anchor_tokens = max(self.max_slide_anchor_tokens or 0, anchor)
        self.window_start = start
        self.hop = min(self.model.STREAM_TOKEN_MAX_HOP_LEN, self.hop * self.model.STREAM_SCALE_FACTOR)
        if self.on_block is not None:
            self.on_block(block=self.blocks, committed=self.committed, count=count, held=len(self.history),
                          capacity=self.capacity, previous_size=previous_size,
                          previous_start=previous_start, window_start=start, target_anchor_tokens=anchor)
        return pcm

    @torch.inference_mode()
    def feed(self, tokens, reference, emit):
        if self.closed:
            raise RuntimeError("speech decoder is closed")
        for token in tokens:
            self.pending.append((int(token), reference))
            if self.origin is None:
                self.origin = reference.token_count if reference is not None else 0
            if len(self.pending) >= self.base_hop + self.lookahead:
                size = self._block_size()
                if len(self.pending) >= size + self.lookahead:
                    emit(self._decode(size, final=False))

    @torch.inference_mode()
    def flush_write(self, emit):
        """Release this WRITE's remaining samples, retaining both acoustic histories."""
        if self.closed:
            raise RuntimeError("speech decoder is closed")
        if self.pending:
            emit(self._decode(len(self.pending), final=False, write_end=True))
        elif self.committed:
            emit(self.hift.feed(self.mel[..., :0], flush_tail=True))
        if self.hift.total_samples != self.committed * self.ratio * self.model.STREAM_SAMPLES_PER_MEL:
            raise RuntimeError("WRITE ended with unplayed speech samples")

    @torch.inference_mode()
    def finish(self, emit):
        if self.closed:
            return
        if self.pending:
            emit(self._decode(len(self.pending), final=True))
        elif self.committed:
            emit(self.hift.feed(self.mel[..., :0], finalize=True))
        self.closed = True
        if self.hift.total_samples != self.committed * self.ratio * self.model.STREAM_SAMPLES_PER_MEL:
            raise RuntimeError("emitted PCM length does not match committed speech tokens")
