"""Sample-accurate speech onset and silent context boundaries for a live stream."""
from collections import deque

import numpy as np

from .realtime_protocol import IN_RATE
from .silero_vad import FRAME

ONSET_THRESHOLD = 0.03
VOICE_THRESHOLD = 0.08
PREROLL_FRAMES = 10
SILENCE_RESET_SEC = 3.0
SILENCE_SAMPLES = round(SILENCE_RESET_SEC * IN_RATE)


class SilenceResetGate:
    """Yield contiguous PCM or None for a reset, in source order within each packet.

    Count actual samples, not WebSocket packets or wall time. Two consecutive
    positive frames open the gate. Once open, require two stronger frames to
    interrupt a pause so a single noise spike cannot restart the silence clock.
    """

    def __init__(self, detector):
        self.detector = detector
        detector.reset()
        self.tail = np.empty(0, dtype=np.float32)
        self.history = deque(maxlen=PREROLL_FRAMES + 2)
        self.active = self.onset = self.voiced = False
        self.candidate = None
        self.quiet = 0

    def _accept(self, frame, voiced, parts):
        self.voiced = voiced
        if voiced:
            self.quiet = 0
        remaining = SILENCE_SAMPLES - self.quiet
        if voiced or frame.size < remaining:
            parts.append(frame)
            if not voiced:
                self.quiet += frame.size
            return

        # The 3 s sample boundary falls inside a 32 ms Silero frame.
        parts.append(frame[:remaining])
        yield np.concatenate(parts)
        parts.clear()
        self.active = False
        self.quiet = 0
        if remaining < frame.size:
            self.history.append(frame[remaining:].copy())
        yield None

    def push(self, samples, *, final=False):
        audio = np.concatenate((self.tail, samples)) if self.tail.size else samples
        end = audio.size if final else audio.size // FRAME * FRAME
        self.tail = audio[end:].copy()
        parts = []
        for offset in range(0, end, FRAME):
            frame = audio[offset:min(offset + FRAME, end)]
            query = frame if frame.size == FRAME else np.pad(frame, (0, FRAME - frame.size))
            score = self.detector.score(query)
            strong = score >= VOICE_THRESHOLD

            if self.candidate is not None:
                # This may cross a reset. In that case the current frame must
                # be processed by the newly armed onset gate below.
                candidate, self.candidate = self.candidate, None
                yield from self._accept(candidate, strong, parts)
            if not self.active:
                self.history.append(frame.copy())
                if self.onset and score >= ONSET_THRESHOLD:
                    parts.extend(self.history)
                    self.history.clear()
                    self.active, self.onset, self.voiced = True, False, strong
                else:
                    self.onset = score >= ONSET_THRESHOLD
            elif strong and not self.voiced:
                self.candidate = frame.copy()
            else:
                yield from self._accept(frame, strong, parts)

        if final and self.candidate is not None:
            candidate, self.candidate = self.candidate, None
            yield from self._accept(candidate, False, parts)
        if parts:
            yield np.concatenate(parts)
