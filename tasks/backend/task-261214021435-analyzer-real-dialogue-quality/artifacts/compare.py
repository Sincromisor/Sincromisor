"""固定65文を5条件・複数スタイルで合成し、検証可能な原本を非公開領域へ保存する。"""

import argparse
import logging
import os
import socket
import subprocess
import sys
import time
from collections.abc import Generator
from contextlib import closing, contextmanager
from pathlib import Path

import requests
from experiment import (
    CASES,
    FIXTURE,
    MODES,
    OUT,
    PAUSE,
    RATE,
    ROOT,
    Case,
    Condition,
    Manifest,
    Origin,
    Record,
    Style,
    check_private_output,
    load_cases,
    pcm,
    sha256,
    stem,
    validate_manifest,
    validate_origin,
    write_model,
)
from japanese_analyzer.analyzer import AnalyzerStatus, VoiceVoxStandardAnalyzer
from japanese_analyzer.mecari.assets import MECARI_MODEL_RELEASE
from japanese_analyzer.mecari_analyzer import build_mecari_analyzer_version
from japanese_analyzer.reading_dictionary import ReadingDictionary
from japanese_analyzer.text_normalizer import prepare_reading_text
from japanese_analyzer.voicevox_client import VoiceVoxQueryClient
from pydantic import BaseModel, TypeAdapter
from sincro_models import VoiceVoxQuery
from voice_synthesizer.VoiceSynthesizer import VoiceSynthesizer

LOGGER = logging.getLogger(__name__)
ANALYZER_PORT = 18081
ANALYZER_URL = f"http://127.0.0.1:{ANALYZER_PORT}/api/v1/JapaneseAnalyzer"
STARTUP_TIMEOUT = 60
HTTP_TIMEOUT = (5, 45)
ANALYZER_DIR = ROOT / "sincromisor-server/japanese-analyzer"


class Settings(BaseModel):
    """実行時のポート、話者、モデルと原本保存方針を保持する。"""

    port: int
    styles: list[int]
    worker: Path
    model: Path
    force: bool


class SpeakerStyle(BaseModel):
    """VOICEVOX /speakers 内のスタイルを検証する。"""

    id: int
    name: str


class Speaker(BaseModel):
    """VOICEVOX /speakers の話者情報を検証する。"""

    name: str
    styles: list[SpeakerStyle]


class UpdateInfo(BaseModel):
    """VOICEVOX /engine_manifest の update_infos 先頭要素から版を取り出す。"""

    version: str


class EngineManifest(BaseModel):
    """VOICEVOX /engine_manifest から再現に必要な版を取り出す。"""

    manifest_version: str
    version: str | None = None
    update_infos: list[UpdateInfo] = []

    def resolved_version(self) -> str:
        """HTTP応答にversionが無い場合はupdate_infos先頭とmanifest_versionを返す。"""
        if self.version:
            return self.version
        if self.update_infos:
            return f"{self.update_infos[0].version} (manifest {self.manifest_version})"
        return f"manifest {self.manifest_version}"


def _check_http(response: requests.Response) -> None:
    if response.status_code != 200:
        raise RuntimeError(f"HTTP failure: {response.status_code}")


def _engine_metadata(
    engine: VoiceSynthesizer, settings: Settings, folder: Path
) -> tuple[list[Style], str, str, list[str]]:
    """実エンジンの版と利用可能なスタイルを取得し、応答原本を保存する。"""
    bodies: dict[str, bytes] = {}
    for endpoint in ("version", "core_versions", "engine_manifest", "speakers"):
        with engine.session.get(
            f"{engine.base_url}/{endpoint}", timeout=HTTP_TIMEOUT
        ) as response:
            _check_http(response)
            bodies[endpoint] = response.content
            (folder / f"{endpoint}.json").write_bytes(response.content)
    speakers = TypeAdapter(list[Speaker]).validate_json(bodies["speakers"])
    available = {
        style.id: Style(id=style.id, name=style.name, speaker=speaker.name)
        for speaker in speakers
        for style in speaker.styles
    }
    if not set(settings.styles) <= available.keys():
        raise ValueError("Requested VOICEVOX style is unavailable")
    return (
        [available[id_] for id_ in settings.styles],
        TypeAdapter(str).validate_json(bodies["version"]),
        EngineManifest.model_validate_json(
            bodies["engine_manifest"]
        ).resolved_version(),
        TypeAdapter(list[str]).validate_json(bodies["core_versions"]),
    )


def _expected_version(
    condition: Condition, dictionary: ReadingDictionary, model_hash: str
) -> str:
    adjusted = condition.endswith("-adjusted")
    selected = dictionary if adjusted else ReadingDictionary.empty()
    if condition.startswith("mecari"):
        return build_mecari_analyzer_version(
            model_version=MECARI_MODEL_RELEASE,
            model_digest=model_hash,
            rules_enabled=adjusted,
            dictionary_fingerprint=selected.fingerprint,
        )
    # 標準版の生成規則は実装に委ねる。版取得用のクライアントは通信を行わない。
    analyzer = VoiceVoxStandardAnalyzer(
        VoiceVoxQueryClient(lambda: None),
        dictionary=selected,
        enable_normalization_rules=adjusted,
    )
    try:
        version = analyzer.status().analyzer_version
        if version is None:
            raise RuntimeError("Standard analyzer version unavailable")
        return version
    finally:
        analyzer.close()


def _input_hashes(settings: Settings) -> dict[str, str]:
    hashes = {
        "cases": sha256(CASES),
        "dictionary": sha256(FIXTURE),
        "worker": sha256(settings.worker),
        "model": sha256(settings.model),
    }
    sources = [
        ANALYZER_DIR / "JapaneseAnalyzerProcess.py",
        *sorted((ANALYZER_DIR / "src/japanese_analyzer").rglob("*.py")),
        *sorted((ROOT / "sincromisor-server/voice-synthesizer/src").rglob("*.py")),
        *sorted(Path(__file__).parent.glob("*.py")),
    ]
    hashes.update({str(path.relative_to(ROOT)): sha256(path) for path in sources})
    return hashes


def _manifest(
    settings: Settings,
    engine: VoiceSynthesizer,
    cases: list[Case],
    hashes: dict[str, str],
) -> Manifest:
    styles, version, manifest_version, cores = _engine_metadata(engine, settings, OUT)
    dictionary = ReadingDictionary.load_from_csv(FIXTURE)
    versions: dict[Condition, str] = {}
    rules: dict[Condition, dict[str, list[str]]] = {}
    for condition in MODES:
        versions[condition] = (
            version
            if condition == "direct"
            else _expected_version(condition, dictionary, hashes["model"])
        )
        adjusted = condition.endswith("-adjusted")
        # 同じ規則名でも標準とMecariでは置換先が異なるため、方式別に実装を呼ぶ。
        rules[condition] = {
            case.number: [
                item.rule_id
                for item in prepare_reading_text(
                    case.text,
                    dictionary=dictionary if adjusted else None,
                    enable_normalization_rules=adjusted,
                    mode="mecari" if condition.startswith("mecari") else "voicevox",
                ).adjustments
            ]
            for case in cases
        }
    return Manifest(
        hashes=hashes,
        styles=styles,
        versions=versions,
        engine_version=version,
        engine_manifest_version=manifest_version,
        core_versions=cores,
        rules=rules,
        source_revision=subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
        ).strip(),
    )


@contextmanager
def _analyzer(
    condition: Condition, settings: Settings, version: str
) -> Generator[str | None]:
    """各条件専用の子プロセスを起動し、準備と版を確認してから合成へ渡す。"""
    if condition == "direct":
        yield None
        return
    # 他のサービスを誤って評価しないよう、起動前に待受ポートの空きを確認する。
    with socket.socket() as probe:
        # Uvicornと同じく終了した接続のTIME_WAITを許容し、稼働中の待受だけを拒否する。
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(("127.0.0.1", ANALYZER_PORT))
    adjusted = condition.endswith("-adjusted")
    backend = "mecari" if condition.startswith("mecari") else "voicevox"
    args = [
        sys.executable,
        str(ANALYZER_DIR / "JapaneseAnalyzerProcess.py"),
        "--host",
        "127.0.0.1",
        "--port",
        str(ANALYZER_PORT),
        "--voicevox-host",
        "127.0.0.1",
        "--voicevox-port",
        str(settings.port),
        "--analyzer-mode",
        backend,
        "--mecari-worker",
        str(settings.worker),
        "--mecari-model",
        str(settings.model),
        "--normalization-rules",
        str(adjusted),
        "--proper-noun-dictionary",
        str(FIXTURE) if adjusted else "",
    ]
    # 環境変数から別の解析器やConsul登録が選ばれるのを防ぐ。
    env = {k: v for k, v in os.environ.items() if not k.startswith("SINCRO_")}
    with (
        (OUT / f"{condition}.log").open("wb") as log,
        subprocess.Popen(
            args, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT
        ) as proc,
    ):
        try:
            deadline = time.monotonic() + STARTUP_TIMEOUT
            while time.monotonic() < deadline and proc.poll() is None:
                try:
                    with requests.get(
                        ANALYZER_URL + "/statuses", timeout=2
                    ) as response:
                        if response.status_code == 200:
                            status = AnalyzerStatus.model_validate_json(
                                response.content
                            )
                            if (
                                not status.ready
                                or status.analyzer_mode != backend
                                or status.analyzer_version != version
                            ):
                                raise ValueError("Unexpected analyzer startup status")
                            break
                except requests.ConnectionError, requests.Timeout:
                    # HTTP待受開始前は接続できないので、起動期限まで再試行する。
                    pass
                time.sleep(0.2)
            else:
                raise RuntimeError(f"Analyzer startup failed: {condition}")
            yield ANALYZER_URL
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                LOGGER.warning("Analyzer shutdown timed out: %s", condition)
                proc.kill()
                proc.wait()


def _synthesize(
    engine: VoiceSynthesizer,
    url: str | None,
    manifest: Manifest,
    condition: Condition,
    style: int,
    case: Case,
) -> None:
    dest = stem(OUT, style, case.number, condition)
    status = None
    status_http = None
    origin = None
    if url is None:
        response = engine.session.post(
            engine.base_url + "/audio_query",
            params={"text": case.text, "speaker": style},
            timeout=HTTP_TIMEOUT,
        )
    else:
        with requests.get(url + "/statuses", timeout=HTTP_TIMEOUT) as status_response:
            _check_http(status_response)
            status_http = status_response.status_code
            dest.with_suffix(".status.json").write_bytes(status_response.content)
            status = AnalyzerStatus.model_validate_json(status_response.content)
        response = engine.session.post(
            url + "/voicevox/audio_query",
            json={"text": case.text, "style_id": style},
            timeout=HTTP_TIMEOUT,
        )
    with response:
        _check_http(response)
        query_http = response.status_code
        dest.with_suffix(".raw.json").write_bytes(response.content)
        raw = VoiceVoxQuery.model_validate_json(response.content)
        if url is not None:
            origin = Origin.model_validate(
                {
                    "mode": response.headers["X-Analyzer-Mode"],
                    "version": response.headers["X-Analyzer-Version"],
                    "fallback": response.headers["X-Analyzer-Fallback"],
                }
            )
    query = raw.model_copy(deep=True)
    query.prePhonemeLength = query.postPhonemeLength = PAUSE
    query.outputSamplingRate = RATE
    query.outputStereo = False
    engine.query_filter(query, sec=PAUSE)
    # HTTP状態を記録するため、既存query_synthesisと同じ完全WAV APIを直接呼ぶ。
    with engine.session.post(
        engine.base_url + "/synthesis",
        params={"speaker": style},
        data=query.model_dump_json(),
        headers={"Content-Type": "application/json"},
        timeout=HTTP_TIMEOUT,
    ) as response:
        _check_http(response)
        synthesis_http = response.status_code
        wav_path = dest.with_suffix(".wav")
        wav_path.write_bytes(response.content)
    record = Record(
        number=case.number,
        style=style,
        condition=condition,
        query_http=query_http,
        synthesis_http=synthesis_http,
        status_http=status_http,
        status=status,
        origin=origin,
        raw=raw,
        query=query,
        frames=len(pcm(wav_path)) // 2,
        sha256=sha256(wav_path),
    )
    write_model(dest.with_suffix(".json"), record)
    if validate_origin(record, manifest):
        LOGGER.warning(
            "Fallback: style=%s case=%s condition=%s", style, case.number, condition
        )


def main(settings: Settings) -> None:
    """入力を固定して全件合成し、終了時に依存先が同一だったことを確認する。"""
    os.umask(0o077)
    check_private_output()
    if (
        len(settings.styles) < 2
        or settings.styles[0] != 0
        or len(set(settings.styles)) != len(settings.styles)
    ):
        raise ValueError(
            "Specify style 0 first and at least one distinct secondary style"
        )
    if OUT.exists() and not settings.force:
        raise FileExistsError(f"Output already exists: {OUT.name}")
    cases = load_cases()
    hashes = _input_hashes(settings)
    if OUT.exists():
        # 再試行時も聴取済みの対応表・原本を保持するため、旧実行を退避する。
        OUT.rename(OUT.with_name(f"{OUT.name}.previous-{time.time_ns()}"))
    OUT.mkdir(parents=True)
    (OUT / "cases.csv").write_bytes(CASES.read_bytes())
    with closing(VoiceSynthesizer(port=settings.port)) as engine:
        manifest = _manifest(settings, engine, cases, hashes)
        validate_manifest(manifest)
        write_model(OUT / "manifest.json", manifest)
        for condition in MODES:
            start = time.monotonic()
            with _analyzer(condition, settings, manifest.versions[condition]) as url:
                for style in manifest.styles:
                    for case in cases:
                        _synthesize(engine, url, manifest, condition, style.id, case)
            LOGGER.info(
                "Condition completed: %s seconds=%.1f",
                condition,
                time.monotonic() - start,
            )
            check = OUT / f"engine-after-{condition}"
            check.mkdir()
            if _engine_metadata(engine, settings, check) != (
                manifest.styles,
                manifest.engine_version,
                manifest.engine_manifest_version,
                manifest.core_versions,
            ):
                raise ValueError("VOICEVOX metadata changed during comparison")
        if _input_hashes(settings) != hashes:
            raise ValueError("Input files changed during comparison")
    # 中断した合成を集計対象から外す完了印。全件と入力の検証後にだけ生成する。
    write_model(OUT / "complete.json", manifest)


def _parse_args() -> Settings:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=50021)
    parser.add_argument("--styles", default="0,3")
    parser.add_argument(
        "--worker", type=Path, default=ROOT / "work.agents/mecari-build/mecari_worker"
    )
    parser.add_argument(
        "--model",
        type=Path,
        default=ROOT / "work.agents/mecari-models/mecari_prons_pitch.bin",
    )
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    return Settings(
        port=args.port,
        styles=[int(id_) for id_ in args.styles.split(",")],
        worker=args.worker.resolve(),
        model=args.model.resolve(),
        force=args.force,
    )


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main(_parse_args())
