"""標準入出力を実際に使い、読取り境界の異常と取消後の隔離を確認する。"""

import sys
from threading import Event

import pytest
from voice_synthesizer.local_worker import LocalWorker, WorkerError

_CHILD = """
import sys, json, time, base64
print(json.dumps(dict(type='ready', protocol=4, model=dict(voices=['none'],sample_rate=48000))))
for line in sys.stdin:
    request = json.loads(line)
    key, text = request['id'], request['text']
    if text == 'exit': sys.exit(1)
    if text == 'stall': time.sleep(30)
    if text == 'bad': print('invalid'); continue
    if text == 'large': print('x'*150000); continue
    audio = base64.b64encode(int(key).to_bytes(2,'little')).decode()
    print(json.dumps(dict(type='chunk',id='wrong' if text=='id' else key,seq=int(text=='seq'),pcm=audio)))
    print(json.dumps(dict(type='end',id=key,stop='complete',samples=2 if text=='end' else 1)))
"""


def worker() -> LocalWorker:
    return LocalWorker([sys.executable, "-u", "-c", _CHILD], "none", timeout=0.3)


def test_serial_cancel_and_reuse():
    """別接続の待機取消は実行中の要求を止めず、途中終了時は子を交換する。"""
    service = worker()
    service.start()
    try:
        assert service.ready
        before = Event()
        before.set()
        with pytest.raises(InterruptedError):
            next(service.synthesize("idle", before))
        assert service.ready
        assert list(service.synthesize("first", Event())) == [b"\x01\x00"]
        stop = Event()
        stream = service.synthesize("second", stop)
        assert next(stream) == b"\x02\x00"
        cancelled = Event()
        cancelled.set()
        with pytest.raises(InterruptedError):
            next(service.synthesize("waiting", cancelled))
        stop.set()
        with pytest.raises(InterruptedError):
            next(stream)
        assert not service.ready
        assert list(service.synthesize("next", Event())) == [b"\x03\x00"]
    finally:
        service.close()
    assert not service.ready


@pytest.mark.parametrize("fault", ["exit", "bad", "stall", "id", "seq", "end", "large"])
def test_fault_is_not_eof(fault):
    service = worker()
    try:
        with pytest.raises(WorkerError):
            list(service.synthesize(fault, Event()))
        assert not service.ready
        assert list(service.synthesize("next", Event())) == [b"\x02\x00"]
    finally:
        service.close()
