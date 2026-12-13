"""音声合成との競合を外して、前処理・予測・カナ変換までの待ちを測る。"""

import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from time import perf_counter

from japanese_analyzer import MecariQueryAnalyzer
from measure import TEXTS
from placement import OUT, service
from summary import VERSIONS, distribution


def predict(backend: MecariQueryAnalyzer, gate: Barrier, index: int) -> dict:
    gate.wait(timeout=30)
    start = perf_counter()
    plan = backend.plan(TEXTS[index])
    duration = (perf_counter() - start) * 1000
    if not plan.kana_plan.kana or plan.preparation.dictionary_applied_count != int(
        index == 2
    ):
        raise ValueError("読みまたは辞書適用の不一致")
    return {"index": index, "plan": duration}


def measure(n: int) -> None:
    with (
        service("local-mecari", OUT) as (backend, _),
        ThreadPoolExecutor(max_workers=n) as pool,
    ):
        if (
            not isinstance(backend, MecariQueryAnalyzer)
            or backend.analyzer_version != VERSIONS["mecari"][1]
        ):
            raise ValueError("版不一致")
        rows = []
        for offset in [24, *range(0, 24, n)]:
            gate = Barrier(n)
            jobs = [
                pool.submit(predict, backend, gate, (offset + i) % 3) for i in range(n)
            ]
            rows.extend(job.result() for job in jobs)
    (OUT / f"plan-{n}.json").write_text(json.dumps(rows))
    sys.stdout.write(f"{n} {distribution(rows[n:], 'plan')}\n")


if __name__ == "__main__":
    os.umask(0o077)
    for n in (1, 4, 8):
        measure(n)
