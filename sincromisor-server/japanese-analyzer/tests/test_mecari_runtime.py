"""MecariRuntimeの境界入力・障害隔離・排他制御および実モデル解析を確認する。"""

import hashlib
import os
import selectors
import stat
import sys
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from japanese_analyzer.mecari import (
    MECARI_MODEL_BIN_SHA256,
    MecariModelLoadError,
    MecariRuntime,
    MecariUnanalyzableError,
    MecariWorkerError,
)


def _create_fake_worker(tmp_path: Path, body: str) -> Path:
    script = tmp_path / "fake_mecari_worker.py"
    script.write_text(f"#!{sys.executable}\n{body}", encoding="utf-8")
    script.chmod(script.stat().st_mode | stat.S_IXUSR)
    return script


def test_runtime_model_load_failures(tmp_path: Path):
    model = tmp_path / "mecari_prons_pitch.bin"
    model.write_bytes(b"corrupt-model")
    worker = _create_fake_worker(
        tmp_path,
        """
import json, sys
print(json.dumps({"event": "error", "code": "model_load_failed", "message": "corrupt"}))
sys.stdout.flush()
sys.exit(1)
""",
    )

    # 存在しないバイナリ / モデル / SHA-256不一致 / ワーカー起動時エラーをすべてMecariModelLoadErrorで識別する。
    with pytest.raises(MecariModelLoadError):
        MecariRuntime(
            tmp_path / "missing-bin", model, verify_model_sha256=False
        ).start()

    with pytest.raises(MecariModelLoadError):
        MecariRuntime(
            worker, tmp_path / "missing.bin", verify_model_sha256=False
        ).start()

    with pytest.raises(MecariModelLoadError):
        MecariRuntime(worker, model, verify_model_sha256=True).start()

    with pytest.raises(MecariModelLoadError):
        MecariRuntime(worker, model, verify_model_sha256=False).start()


def test_runtime_boundary_inputs_crash_isolation_and_concurrency(tmp_path: Path):
    model = tmp_path / "mecari_prons_pitch.bin"
    model_bytes = b"dummy-model-bytes"
    model.write_bytes(model_bytes)
    model_sha = hashlib.sha256(model_bytes).hexdigest()

    worker = _create_fake_worker(
        tmp_path,
        """
import base64, json, os, sys, time
print(json.dumps({"event": "ready", "model_identifier": "MJLL", "pron_type": "prons"}))
sys.stdout.flush()
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    if line == "quit":
        break
    req_id_s, b64 = line.split("\\t", 1)
    req_id = int(req_id_s)
    text = base64.b64decode(b64).decode("utf-8")
    if text == "CRASH":
        os._exit(139)
    if text == "HANG":
        time.sleep(2.0)
    if text == "REJECT":
        print(json.dumps({"id": req_id, "ok": False, "code": "analysis_failed", "message": "cannot analyze"}))
        sys.stdout.flush()
        continue
    raw = text.encode("utf-8")
    print(json.dumps({
        "id": req_id,
        "ok": True,
        "normalized_text": text,
        "trailing_whitespace": "",
        "tokens": [{
            "leading_whitespace": "",
            "surface": text,
            "normalized_surface": text,
            "orig_byte_begin": 0,
            "orig_byte_end": len(raw),
            "norm_byte_begin": 0,
            "norm_byte_end": len(raw),
            "is_semiotic": False,
            "pron_parts": [{
                "pronunciation": "てすと",
                "moras": ["て", "す", "と"],
                "kind": "speech",
                "silence_level": None,
                "has_accent": True,
                "phrase_start": True,
                "accent_type": 1,
                "is_foreign_script": False,
            }],
        }],
    }, ensure_ascii=False))
    sys.stdout.flush()
""",
    )

    with MecariRuntime(
        worker_binary=worker,
        model_path=model,
        verify_model_sha256=True,
        expected_model_sha256=model_sha,
        request_timeout=0.3,
        max_input_utf8_bytes=256,
        max_latin_run_chars=32,
    ) as runtime:
        assert runtime.is_ready
        first_pid = runtime.worker_pid
        assert first_pid is not None

        # 入力検証で空文字・空白のみ・NUL・サロゲート・長文・半角/全角連続英字を解析不能として拒否する。
        for bad in (
            "",
            "   \n\t ",
            "abc\x00def",
            "\ud800",
            "あ" * 100,
            "A" * 33,
            "Ｗ" * 33,
        ):
            with pytest.raises(MecariUnanalyzableError):
                runtime.analyze(bad)

        # ワーカー側の解析拒否はワーカーを落とさずMecariUnanalyzableErrorを返す。
        with pytest.raises(MecariUnanalyzableError):
            runtime.analyze("REJECT")
        assert runtime.worker_pid == first_pid

        # 複数スレッドからの同時呼出しでも排他制御で結果が混線せず同じワーカーを再利用する。
        inputs = [f"文{idx}" for idx in range(12)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(runtime.analyze, inputs))
        assert [r.input_text for r in results] == inputs
        assert [r.tokens[0].surface for r in results] == inputs
        assert runtime.worker_pid == first_pid

        # 子プロセスが異常終了しても親プロセスは継続し、次回要求で自動再起動して復旧する。
        with pytest.raises(MecariWorkerError):
            runtime.analyze("CRASH")
        recovered = runtime.analyze("復旧確認")
        assert recovered.tokens[0].surface == "復旧確認"
        second_pid = runtime.worker_pid
        assert second_pid is not None
        assert second_pid != first_pid

        # 時間切れも子プロセスを回収してMecariWorkerErrorを返し、次回要求で復旧する。
        with pytest.raises(MecariWorkerError):
            runtime.analyze("HANG")
        after_timeout = runtime.analyze("再復旧")
        assert after_timeout.tokens[0].surface == "再復旧"

    assert not runtime.is_ready
    with pytest.raises(MecariWorkerError):
        runtime.analyze("終了後")


def test_runtime_stdin_timeout_privacy_framing_and_lifecycle(
    tmp_path: Path, monkeypatch
):
    """書込み詰まり時間切れ、例外秘匿、境界応答長、余剰フレーム、auto_restart=False、起動失敗回収を検証する。"""
    model = tmp_path / "mecari_prons_pitch.bin"
    model.write_bytes(b"dummy")

    # 1. stdinを一切読まないワーカーに対して大きなフレームを送ってもtimeout内で戻る。
    non_reading_worker = _create_fake_worker(
        tmp_path,
        """
import json, sys, time
print(json.dumps({"event": "ready", "model_identifier": "MJLL", "pron_type": "prons"}))
sys.stdout.flush()
time.sleep(5.0)
""",
    )
    with MecariRuntime(
        worker_binary=non_reading_worker,
        model_path=model,
        verify_model_sha256=False,
        request_timeout=0.1,
        max_input_utf8_bytes=200_000,
        max_latin_run_chars=200_000,
    ) as rt:
        started = time.monotonic()
        with pytest.raises(MecariWorkerError, match="timed out"):
            rt.analyze("あ" * 40_000)
        elapsed = time.monotonic() - started
        assert elapsed < 1.5

    # 2. 不正JSONや未知エラーコードでも例外文字列・トレースバックへ秘匿発音が漏れない。
    secret_marker = "ヒミツハツオンMARKER999"
    malformed_worker = _create_fake_worker(
        tmp_path,
        f"""
import json, sys
print(json.dumps({{"event": "ready", "model_identifier": "MJLL", "pron_type": "prons"}}))
sys.stdout.flush()
for line in sys.stdin:
    req_id = int(line.split("\\t", 1)[0])
    if req_id == 1:
        print(json.dumps({{"id": req_id, "ok": False, "code": "{secret_marker}"}}))
    else:
        print(json.dumps({{"id": req_id, "ok": True, "tokens": "not-a-list-{secret_marker}"}}))
    sys.stdout.flush()
""",
    )
    with MecariRuntime(
        worker_binary=malformed_worker,
        model_path=model,
        verify_model_sha256=False,
    ) as rt:
        with pytest.raises(MecariWorkerError) as code_exc:
            rt.analyze("テスト1")
        formatted_code = "".join(traceback.format_exception(code_exc.value))
        assert secret_marker not in formatted_code

        with pytest.raises(MecariWorkerError) as schema_exc:
            rt.analyze("テスト2")
        formatted_schema = "".join(traceback.format_exception(schema_exc.value))
        assert secret_marker not in formatted_schema

    # 3. 改行を除いた厳密なmax_response_bytes一致を受理し、余剰フレームは拒否する。
    exact_payload = (
        '{"id":1,"ok":true,"normalized_text":"a","trailing_whitespace":"","tokens":[]}'
    )
    framing_worker = _create_fake_worker(
        tmp_path,
        f"""
import json, sys
print(json.dumps({{"event": "ready", "model_identifier": "MJLL", "pron_type": "prons"}}))
sys.stdout.flush()
line = sys.stdin.readline()
if line:
    sys.stdout.write({exact_payload!r} + "\\n")
    sys.stdout.flush()
line2 = sys.stdin.readline()
if line2:
    # 余剰フレームを連続送信する異常ワーカー。
    sys.stdout.write({exact_payload.replace('"id":1', '"id":2')!r} + "\\n" + {exact_payload.replace('"id":1', '"id":3')!r} + "\\n")
    sys.stdout.flush()
""",
    )
    with MecariRuntime(
        worker_binary=framing_worker,
        model_path=model,
        verify_model_sha256=False,
        max_response_bytes=len(exact_payload.encode("utf-8")),
    ) as rt:
        res = rt.analyze("a")
        assert res.normalized_text == "a"
        with pytest.raises(MecariWorkerError, match="trailing"):
            rt.analyze("a")

    # 4. auto_restart=False でstart()直後に子プロセスが終了した場合、analyze()で再起動しない。
    dying_worker = _create_fake_worker(
        tmp_path,
        """
import json, sys
print(json.dumps({"event": "ready", "model_identifier": "MJLL", "pron_type": "prons"}))
sys.stdout.flush()
sys.exit(0)
""",
    )
    rt_no_restart = MecariRuntime(
        worker_binary=dying_worker,
        model_path=model,
        verify_model_sha256=False,
        auto_restart=False,
    )
    rt_no_restart.start()
    time.sleep(0.1)
    assert not rt_no_restart.is_ready
    with pytest.raises(MecariWorkerError):
        rt_no_restart.analyze("確認")
    rt_no_restart.close()

    # 5. selector初期化失敗時でも起動した子プロセスをリークせずMecariModelLoadErrorへ変換する。
    class _BrokenSelector:
        def __enter__(self):
            raise OSError("selector broken")

        def __exit__(self, *_args):
            return False

    monkeypatch.setattr(selectors, "DefaultSelector", _BrokenSelector)
    rt_broken = MecariRuntime(
        worker_binary=non_reading_worker,
        model_path=model,
        verify_model_sha256=False,
    )
    with pytest.raises(MecariModelLoadError):
        rt_broken.start()
    assert rt_broken.worker_pid is None


def _resolve_real_mecari_paths() -> tuple[Path, Path] | None:
    worker_env = os.environ.get("SINCRO_MECARI_WORKER_BIN")
    model_env = os.environ.get("SINCRO_MECARI_MODEL_PATH")
    if not worker_env and not model_env:
        return None
    if not worker_env or not model_env:
        raise AssertionError(
            "Both SINCRO_MECARI_WORKER_BIN and SINCRO_MECARI_MODEL_PATH must be set."
        )
    worker = Path(worker_env)
    model = Path(model_env)
    if not worker.is_file() or not model.is_file():
        raise AssertionError(
            f"Configured real Mecari paths do not exist: worker={worker}, model={model}"
        )
    return worker, model


@pytest.mark.skipif(
    _resolve_real_mecari_paths() is None,
    reason="Real mecari_worker binary and mecari_prons_pitch.bin are not configured.",
)
def test_real_mecari_model_analysis_and_boundaries(tmp_path: Path):
    paths = _resolve_real_mecari_paths()
    assert paths is not None
    worker_bin, model_path = paths

    empty = tmp_path / "empty.bin"
    empty.touch()
    with pytest.raises(MecariModelLoadError):
        MecariRuntime(
            worker_binary=worker_bin, model_path=empty, verify_model_sha256=False
        ).start()

    # FlatBuffers識別子位置(offset 4)にMJLLを持つ破損モデルおよび途中で切れた実モデルを
    # 実バイナリの構造検証で異常終了なく拒否できることを確認する。
    corrupt_model = tmp_path / "corrupt.bin"
    corrupt_model.write_bytes(b"\x14\x00\x00\x00MJLL" + b"\xff" * 64)
    with pytest.raises(MecariModelLoadError):
        MecariRuntime(
            worker_binary=worker_bin,
            model_path=corrupt_model,
            verify_model_sha256=False,
        ).start()

    truncated_model = tmp_path / "truncated.bin"
    truncated_model.write_bytes(model_path.read_bytes()[:1024])
    with pytest.raises(MecariModelLoadError):
        MecariRuntime(
            worker_binary=worker_bin,
            model_path=truncated_model,
            verify_model_sha256=False,
        ).start()

    with MecariRuntime(
        worker_binary=worker_bin,
        model_path=model_path,
        verify_model_sha256=True,
        expected_model_sha256=MECARI_MODEL_BIN_SHA256,
    ) as runtime:
        pid = runtime.worker_pid
        assert pid is not None

        # 同じファイルを参照する読取専用のプライベートマッピングを確認する。
        maps = Path(f"/proc/{pid}/maps")
        if maps.exists():
            assert any(
                line.endswith(f" {model_path.resolve()}") and line.split()[1] == "r--p"
                for line in maps.read_text().splitlines()
            )

        _check_original_ranges(runtime)
        # 1. 「東京へ行きますか？」: 原文対応、発音、句開始、モーラ核位置、末尾休止を確認する。
        tokyo = runtime.analyze("東京へ行きますか？")
        assert tokyo.has_speech_moras
        raw_tokyo = tokyo.input_text.encode("utf-8")
        for token in tokyo.tokens:
            assert (
                raw_tokyo[token.orig_byte_begin : token.orig_byte_end].decode("utf-8")
                == token.surface
            )
        surfaces = [t.surface for t in tokyo.tokens]
        assert surfaces == ["東京", "へ", "行き", "ます", "か", "？"]
        assert tokyo.tokens[0].pron_parts[0].pronunciation == "とーきょー"
        assert tokyo.tokens[0].pron_parts[0].moras == ["と", "ー", "きょ", "ー"]
        assert tokyo.tokens[0].pron_parts[0].phrase_start is True
        assert tokyo.tokens[0].pron_parts[0].accent_type == 0
        assert tokyo.tokens[2].pron_parts[0].phrase_start is True
        assert tokyo.tokens[2].pron_parts[0].accent_type == 0
        assert tokyo.tokens[3].pron_parts[0].phrase_start is False
        assert tokyo.tokens[3].pron_parts[0].accent_type == 1
        assert tokyo.tokens[-1].pron_parts[0].kind == "silence"
        assert tokyo.tokens[-1].pron_parts[0].silence_level == "medium"

        # 2. 「14:30に集合です。」: 1トークン複数発音部分・複数句開始と核位置を確認する。
        meeting = runtime.analyze("14:30に集合です。")
        assert meeting.has_speech_moras
        assert meeting.tokens[0].surface == "14:30"
        assert meeting.tokens[0].is_semiotic is True
        assert [p.accent_type for p in meeting.tokens[0].pron_parts] == [
            1,
            0,
            0,
            0,
            1,
            0,
        ]
        assert [p.phrase_start for p in meeting.tokens[0].pron_parts] == [
            True,
            False,
            False,
            True,
            False,
            False,
        ]
        assert meeting.tokens[3].pron_parts[0].accent_type == 1
        assert meeting.tokens[-1].pron_parts[0].kind == "silence"

        # 3. 記号のみ: プロセス終了せず休止・無音として区別できる。
        punct = runtime.analyze("？！。、")
        assert not punct.has_speech_moras
        assert all(
            part.kind in ("silence", "empty")
            for token in punct.tokens
            for part in token.pron_parts
        )

        # 4. 長文（約2,000文字）と境界入力: 異常終了せず同じワーカーを再利用する。
        long_text = "東京へ行きますか？14:30に集合です。" * 100
        long_result = runtime.analyze(long_text)
        assert long_result.has_speech_moras
        assert len(long_result.tokens) > 100

        for rejected in ("", "   ", "A" * 2000, "あ" * 6000):
            with pytest.raises(MecariUnanalyzableError):
                runtime.analyze(rejected)

        # 5. 同時要求でも同一ワーカーを安全に共有する。
        batch = [
            "東京へ行きますか？",
            "14:30に集合です。",
            "-3℃です。",
            "Sincromisor",
        ] * 4
        with ThreadPoolExecutor(max_workers=4) as pool:
            batch_results = list(pool.map(runtime.analyze, batch))
        assert [r.input_text for r in batch_results] == batch
        assert all(r.has_speech_moras for r in batch_results)
        assert runtime.worker_pid == pid


def _check_original_ranges(runtime: MecariRuntime) -> None:
    """展開文字を複数ノードに分けても原文範囲と空白を重複・欠落させない。"""
    text = "　㈱ Ｇｏｏｇｌｅ ½ ｱｲｳ　"
    result = runtime.analyze(text)
    assert result.normalized_text == "(株) Google ½ アイウ"
    assert result.trailing_whitespace == "　"
    symbol, word, fraction, *_ = result.tokens
    assert (symbol.surface, symbol.normalized_surface) == ("㈱", "(株)")
    assert [p.pronunciation for p in symbol.pron_parts] == ["∅", "かぶ", "sil-s"]
    assert word.pron_parts[0].is_foreign_script
    assert not any(p.is_foreign_script for p in fraction.pron_parts)
    assert (
        "".join(t.leading_whitespace + t.surface for t in result.tokens)
        + result.trailing_whitespace
        == text
    )
    for token in result.tokens:
        assert (
            text.encode()[token.orig_byte_begin : token.orig_byte_end]
            == token.surface.encode()
        )
        assert (
            result.normalized_text.encode()[token.norm_byte_begin : token.norm_byte_end]
            == token.normalized_surface.encode()
        )
