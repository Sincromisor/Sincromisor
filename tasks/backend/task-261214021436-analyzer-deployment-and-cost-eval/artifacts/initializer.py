"""初期化時に空の保存先から取得する案を、ビルド済みの検証イメージ内で測る。"""

import sys
import tempfile
from pathlib import Path
from time import perf_counter

from japanese_analyzer.mecari.assets import prepare_model, sha256_file
from japanese_analyzer.mecari.runtime import MecariRuntime

WORKER = Path("/opt/sincromisor/mecari_worker")


def main() -> None:
    for name in ("LICENSE", "README.md", "THIRD_PARTY_NOTICES"):
        if not (Path("notices") / name).stat().st_size:
            raise RuntimeError(name)
    sys.stdout.write(sha256_file(WORKER) + "\n")
    with tempfile.TemporaryDirectory() as tmp:
        for action in ("取得", "再利用"):
            start = perf_counter()
            model = prepare_model(Path(tmp))
            prepared = perf_counter()
            with MecariRuntime(WORKER, model) as runtime:
                result = runtime.analyze("東京へ行きますか？")
                elapsed = perf_counter() - prepared
                if not result.tokens:
                    raise RuntimeError("解析結果が空")
            sys.stdout.write(
                f"{action} {prepared - start:.3f} 秒、初回解析 {elapsed:.3f} 秒\n"
            )


if __name__ == "__main__":
    main()
