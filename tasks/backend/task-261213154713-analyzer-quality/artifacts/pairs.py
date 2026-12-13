"""四つの聴取観点を短時間で比較できるよう、無作為順の対を一つのWAVにまとめる。"""

import csv
import os
import secrets
import wave

from compare import OUT, RATE

# 句の結合、平板語、無声化、疑問文末、読点後の間、語尾の無声化を順に比べる。
PAIRS = ("10", "14", "17", "18", "19", "20")


def main() -> None:
    """回答との対応を失わないよう、既に存在する対応表は上書きしない。"""
    os.umask(0o077)
    with (
        (OUT / "pair-key.csv").open("x", newline="") as f,
        wave.open(str(OUT / "blind/pairs.wav"), "wb") as track,
    ):
        track.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        key = csv.writer(f)
        key.writerow(["番号", "記号", "方式", "開始秒"])
        for num in PAIRS:
            modes = ["standard", "adjusted"]
            secrets.SystemRandom().shuffle(modes)
            for label, mode in zip("AB", modes, strict=True):
                key.writerow([num, label, mode, round(track.tell() / RATE, 2)])
                with wave.open(str(OUT / f"{num}-{mode}.wav")) as audio:
                    track.writeframes(audio.readframes(audio.getnframes()))
                # 対の間は2秒、同じ文の比較は0.5秒空ける。
                gap = RATE // 2 if label == "A" else 2 * RATE
                track.writeframes(b"\0\0" * gap)


if __name__ == "__main__":
    main()
