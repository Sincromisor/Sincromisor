"""公開例文を実サービスとVOICEVOXで合成し、照合用の原本を非公開領域に残す。"""

import csv
import hashlib
import io
import json
import os
import secrets
import subprocess
import sys
import time
import wave
from collections.abc import Generator
from contextlib import closing, contextmanager
from pathlib import Path

import requests
from japanese_analyzer.reading_dictionary import ReadingDictionary
from japanese_analyzer.text_normalizer import prepare_reading_text
from sincro_models import VoiceVoxQuery
from voice_synthesizer.VoiceSynthesizer import VoiceSynthesizer

TASK = Path(__file__).resolve().parents[1]
ROOT = TASK.parents[2]
OUT = ROOT / "work/private-artifacts" / TASK.name
FIXTURE = (
    ROOT / "sincromisor-server/speech-recognizer-nemo/tests/fixtures/proper_nouns.csv"
)
STYLE = 0
RATE = 48_000
MODES = ("direct", "standard", "raw", "adjusted")


@contextmanager
def analyzer(mode: str, engine_port: int) -> Generator[str | None]:
    """一方式ずつ起動し、実際の準備完了を待ち、失敗時も子プロセスを回収する。"""
    if mode == "direct":
        yield None
        return
    backend = "voicevox" if mode == "standard" else "mecari"
    url = "http://127.0.0.1:18081/api/v1/JapaneseAnalyzer"
    args = [
        sys.executable,
        "sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py",
        "--port",
        "18081",
        "--voicevox-port",
        str(engine_port),
        "--analyzer-mode",
        backend,
        "--mecari-worker",
        "work.agents/mecari-build/mecari_worker",
        "--mecari-model",
        "work.agents/mecari-models/mecari_prons_pitch.bin",
        "--normalization-rules",
        str(mode == "adjusted"),
        "--proper-noun-dictionary",
        str(FIXTURE) if mode == "adjusted" else "",
    ]
    env = {k: v for k, v in os.environ.items() if not k.startswith("SINCRO_")}
    with subprocess.Popen(args, cwd=ROOT, env=env, stdout=subprocess.DEVNULL) as proc:
        try:
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline and proc.poll() is None:
                time.sleep(0.2)
                try:
                    status = requests.get(url + "/statuses", timeout=2)
                except requests.ConnectionError:
                    continue
                if status.ok and status.json()["analyzer_mode"] == backend:
                    break
            else:
                raise RuntimeError("解析サービスの起動に失敗")
            (OUT / f"{mode}.json").write_bytes(status.content)
            yield url
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()


def synthesize(
    engine: VoiceSynthesizer, url: str | None, text: str, dest: Path
) -> None:
    """生クエリと実際の方式を記録し、全条件で同一の会話用調整を適用する。"""
    if url is None:
        q = engine.audio_query(text, STYLE)
        origin = {"Mode": "direct", "Fallback": "false"}
    else:
        response = requests.post(
            url + "/voicevox/audio_query",
            json={"text": text, "style_id": STYLE},
            timeout=45,
        )
        response.raise_for_status()
        origin = {
            k: response.headers["X-Analyzer-" + k]
            for k in ("Mode", "Version", "Fallback")
        }
        q = VoiceVoxQuery.model_validate_json(response.content)
    raw = q.model_dump()
    q.prePhonemeLength = q.postPhonemeLength = 0.1
    q.outputSamplingRate = RATE
    q.outputStereo = False
    engine.query_filter(q, sec=0.1)
    audio = engine.query_synthesis(q, STYLE)
    with wave.open(io.BytesIO(audio)) as wav:
        frames = wav.getnframes()
        if (
            (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2)
            or not frames
            or len(wav.readframes(frames)) != frames * 2
        ):
            raise ValueError("WAV形式またはフレーム数が不正")
    dest.with_suffix(".wav").write_bytes(audio)
    record = {
        "origin": origin,
        "raw": raw,
        "query": q.model_dump(),
        "frames": frames,
        "sha256": hashlib.sha256(audio).hexdigest(),
    }
    dest.with_suffix(".json").write_text(json.dumps(record, ensure_ascii=False))


def listening(cases: dict[str, str]) -> None:
    """方式名を含まない試聴用ファイルを作り、対応表を別に保存する。"""
    folder = OUT / "blind"
    folder.mkdir()
    with (
        (OUT / "key.csv").open("w", newline="") as key,
        (folder / "ratings.csv").open("w", newline="") as form,
    ):
        mapping, ratings = csv.writer(key), csv.writer(form)
        mapping.writerow(["番号", "記号", "方式"])
        ratings.writerow(
            [
                "番号",
                "入力",
                "記号",
                "アクセント",
                "無声化",
                "間",
                "疑問文末",
                "差なし・判断保留・備考",
            ]
        )
        for num, text in cases.items():
            if num == "25":
                continue
            modes = list(MODES)
            secrets.SystemRandom().shuffle(modes)
            for label, mode in zip("ABCD", modes, strict=True):
                (folder / f"{num}{label}.wav").write_bytes(
                    (OUT / f"{num}-{mode}.wav").read_bytes()
                )
                mapping.writerow([num, label, mode])
                ratings.writerow([num, text, label, "", "", "", "", ""])


def main(port: int) -> None:
    """既存の聴取結果を保護するため、出力先の再利用は拒否する。"""
    os.umask(0o077)
    OUT.mkdir(parents=True)
    with (TASK / "artifacts/cases.csv").open() as f:
        cases = {row["番号"]: row["入力"] for row in csv.DictReader(f)}
    dictionary = ReadingDictionary.load_from_csv(FIXTURE)
    rules = {
        num: [
            item.rule_id
            for item in prepare_reading_text(text, dictionary=dictionary).adjustments
        ]
        for num, text in cases.items()
    }
    (OUT / "rules.json").write_text(json.dumps(rules))
    with closing(VoiceSynthesizer(port=port)) as engine:
        for path in ("engine_manifest", "speakers"):
            response = requests.get(f"{engine.base_url}/{path}", timeout=5)
            response.raise_for_status()
            (OUT / f"{path}.json").write_bytes(response.content)
        for mode in MODES:
            with analyzer(mode, port) as url:
                for num, text in cases.items():
                    synthesize(engine, url, text, OUT / f"{num}-{mode}")
    listening(cases)


if __name__ == "__main__":
    main(int(sys.argv[1]))
