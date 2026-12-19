"""Two independent static caches; only the active cache's logits reach the sampler."""


class DualGraph:
    def __init__(self, talker, first, dtype, device):
        # The production decode_graph() memoizes by model and mode; asking twice aliases KV.
        second = talker.__dict__.get('_trial_second_graph')
        if second is None:
            second = type(first)(talker, max_len=first.max_len, ring=True, pin_sos=True)
            talker.__dict__['_trial_second_graph'] = second
        self.graphs = (first, second)
        self.sos = talker.sos_embed(dtype, device)
        self.traces = []
        self.max_len = first.max_len
        self.ring = True
        self.pin_sos = True
        self.reset()

    def reset(self):
        for graph in self.graphs:
            graph.reset()
        self.primary = self.write = 0
        self.traces.clear()

    @property
    def active(self):
        return self.graphs[self.primary]

    @property
    def other(self):
        return self.graphs[1 - self.primary]

    @property
    def pos(self):
        return self.active.pos

    @property
    def on_advance(self):
        return self.active.on_advance

    @on_advance.setter
    def on_advance(self, callback):
        self.active.on_advance = callback

    def _apply(self, x, method):
        before = self.pos
        hidden = getattr(self.active, method)(x)
        after = self.pos
        if after >= 300:
            start = max(0, 300 - before)
            if self.other.pos == 0:
                self.other.prefill(self.sos)
                self.traces.append(dict(action="start", write=self.write, primary="AB"[self.primary],
                                        at=max(300, before), standby="AB"[1 - self.primary]))
            if start < x.size(1):
                part = x[:, start:]
                if part.size(1) == 1:
                    self.other.step(part)
                else:
                    self.other.prefill(part)
        return hidden

    def step(self, x):
        return self._apply(x, 'step')

    def prefill(self, x):
        return self._apply(x, 'prefill')

    def finish_write(self, reason):
        if self.pos < 600:
            return
        assert self.other.pos > 0
        self.traces.append(dict(action='switch', write=self.write, reason=reason, primary="AB"[self.primary],
                                at=self.pos, standby="AB"[1 - self.primary], incoming=self.other.pos))
        self.active.reset()
        self.primary = 1 - self.primary
