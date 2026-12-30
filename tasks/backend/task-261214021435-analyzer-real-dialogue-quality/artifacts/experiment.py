"""比較・集計・聴取で共有する入力と合成記録の契約、原本の検証を定義する。"""

import csv
import hashlib
import re
import subprocess
import wave
from pathlib import Path
from typing import Literal

from japanese_analyzer.analyzer import STANDARD_ANALYZER_VERSION, AnalyzerStatus
from pydantic import BaseModel, TypeAdapter
from sincro_models import VoiceVoxQuery

ARTIFACTS = Path(__file__).resolve().parent
TASK = ARTIFACTS.parent
ROOT = TASK.parents[2]
OUT = ROOT / "work/private-artifacts" / TASK.name
CASES = ARTIFACTS / "cases.csv"
FIXTURE = (
    ROOT / "sincromisor-server/speech-recognizer-nemo/tests/fixtures/proper_nouns.csv"
)

# 条件名は記録ファイルの識別子にも使う。比較時は同一スタイル内で組を作る。
type Condition = Literal[
    "direct", "standard-raw", "standard-adjusted", "mecari-raw", "mecari-adjusted"
]
MODES: tuple[Condition, ...] = (
    "direct",
    "standard-raw",
    "standard-adjusted",
    "mecari-raw",
    "mecari-adjusted",
)
type Severity = Literal["A", "B", "C"]
SEVERITIES: tuple[Severity, ...] = ("A", "B", "C")
CONTROL = "65"
RATE = 48_000
PAUSE = 0.1
COLS = ["番号", "分類", "影響区分", "期待読み", "許容読み", "入力", "備考"]


class Case(BaseModel):
    """固定例文の一行。代替対照だけは期待読みが空になる。"""

    number: str
    category: str
    severity: Severity
    expected: str
    allowed: list[str]
    text: str
    note: str


class Style(BaseModel):
    """VOICEVOXで確認した話者とスタイルの公開識別情報。"""

    id: int
    name: str
    speaker: str


class Manifest(BaseModel):
    """実行前に固定した入力・依存先・条件の識別情報。

    全スタイルで65文を合成するため、これを基準に欠落を検出できる。
    """

    hashes: dict[str, str]
    styles: list[Style]
    versions: dict[Condition, str]
    engine_version: str
    engine_manifest_version: str
    core_versions: list[str]
    rules: dict[Condition, dict[str, list[str]]]
    source_revision: str


class Origin(BaseModel):
    """解析応答の実ヘッダー。directではHTTPヘッダー自体が存在しない。"""

    mode: str
    version: str
    fallback: Literal["true", "false"]


class Record(BaseModel):
    """一合成の原本を識別する記録。生HTTP JSONは別ファイルへ保存する。"""

    number: str
    style: int
    condition: Condition
    query_http: int
    synthesis_http: int
    status_http: int | None
    status: AnalyzerStatus | None
    origin: Origin | None
    raw: VoiceVoxQuery
    query: VoiceVoxQuery
    frames: int
    sha256: str


def load_cases(path: Path = CASES) -> list[Case]:
    """列、連番、読みの文字種、代替対照を検証して固定例文を読み込む。"""
    cases: list[Case] = []
    with path.open(encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file)
        if reader.fieldnames != COLS:
            raise ValueError("Invalid case CSV columns")
        for row in reader:
            if None in row or any(row[col] is None for col in COLS):
                raise ValueError("Invalid case CSV row length")
            case = Case(
                number=row["番号"],
                category=row["分類"],
                severity=TypeAdapter(Severity).validate_python(row["影響区分"]),
                expected=row["期待読み"],
                allowed=row["許容読み"].split("|") if row["許容読み"] else [],
                text=row["入力"],
                note=row["備考"],
            )
            if not case.text or not case.category or "�" in "".join(row.values()):
                raise ValueError(f"Invalid case: {case.number}")
            if case.number != CONTROL and not all(
                re.fullmatch(r"[ぁ-ゖー]+", reading)
                for reading in [case.expected, *case.allowed]
            ):
                raise ValueError(f"Invalid reading: {case.number}")
            cases.append(case)
    if [case.number for case in cases] != [f"{n:02}" for n in range(1, 66)]:
        raise ValueError("Expected cases 01 through 65")
    control = cases[-1]
    if (
        control.text != "？！。、"
        or control.expected
        or control.allowed
        or control.category != "代替対照"
    ):
        raise ValueError("Invalid fallback control")
    if len({case.text for case in cases}) != 65 or {
        case.severity for case in cases[:-1]
    } != set(SEVERITIES):
        raise ValueError("Duplicate cases or missing severity")
    return cases


def sha256(path: Path) -> str:
    """大きなモデルや音声も全体をメモリーへ載せずに識別する。"""
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def stem(folder: Path, style: int, number: str, condition: Condition) -> Path:
    """方式・スタイル・番号が一意になる原本のファイル名を返す。"""
    return folder / f"{style}-{number}-{condition}"


def write_model(path: Path, model: BaseModel) -> None:
    """型付き記録をUTF-8 JSONとして保存する。"""
    path.write_text(model.model_dump_json(indent=2) + "\n", encoding="utf-8")


def check_private_output() -> None:
    """公開範囲外への保存であることをGitの除外規則で確認する。"""
    subprocess.run(["git", "check-ignore", "-q", str(OUT)], cwd=ROOT, check=True)


def validate_manifest(manifest: Manifest, cases_path: Path = CASES) -> None:
    """固定CSVの変更や主スタイル・条件の欠落を検出する。"""
    ids = [style.id for style in manifest.styles]
    if len(ids) < 2 or len(ids) != len(set(ids)) or ids[0] != 0:
        raise ValueError("Expected primary style 0 and at least one other style")
    if manifest.hashes.get("cases") != sha256(cases_path):
        raise ValueError("Case CSV SHA-256 mismatch")
    if not {"cases", "dictionary", "worker", "model"} <= manifest.hashes.keys():
        raise ValueError("Missing input hashes")
    if set(manifest.versions) != set(MODES) or set(manifest.rules) != set(MODES):
        raise ValueError("Missing condition metadata")
    if any(
        set(rules) != {f"{n:02}" for n in range(1, 66)}
        for rules in manifest.rules.values()
    ):
        raise ValueError("Missing per-case rules")


def validate_origin(record: Record, manifest: Manifest) -> bool:
    """HTTPと方式・版を照合する。代替は標準の生解析へ戻る契約に従う。

    戻り値は代替の有無。採点対象からの除外は集計側で行う。
    """
    if record.query_http != 200 or record.synthesis_http != 200:
        raise ValueError("Query or synthesis HTTP failure")
    if record.condition == "direct":
        if (
            record.origin is not None
            or record.status is not None
            or record.status_http is not None
        ):
            raise ValueError("Unexpected analyzer metadata for direct")
        return False
    backend = "mecari" if record.condition.startswith("mecari") else "voicevox"
    status = record.status
    version = manifest.versions[record.condition]
    if (
        record.status_http != 200
        or status is None
        or not status.ready
        or status.worker_type != "JapaneseAnalyzer"
        or status.analyzer_mode != backend
        or status.analyzer_version != version
    ):
        raise ValueError(f"Analyzer status mismatch: {record.condition}")
    origin = record.origin
    if origin is None:
        raise ValueError("Missing analyzer headers")
    fallback = origin.fallback == "true"
    if fallback:
        if (
            backend != "mecari"
            or origin.mode != "voicevox"
            or origin.version != STANDARD_ANALYZER_VERSION
        ):
            raise ValueError("Unexpected fallback headers")
    elif origin.mode != backend or origin.version != version:
        raise ValueError("Analyzer response headers mismatch")
    return fallback


def pcm(path: Path) -> bytes:
    """合成・試聴用の48kHzモノラル16ビットPCMを検証して取り出す。"""
    with wave.open(str(path), "rb") as audio:
        frames = audio.getnframes()
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (
            RATE,
            1,
            2,
        ) or frames <= 0:
            raise ValueError(f"Invalid WAV format: {path.name}")
        data = audio.readframes(frames)
        if len(data) != frames * 2:
            raise ValueError(f"Truncated WAV: {path.name}")
    return data
