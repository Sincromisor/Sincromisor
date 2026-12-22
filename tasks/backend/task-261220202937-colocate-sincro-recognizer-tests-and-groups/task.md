# sincro-recognizerの単体テストを自パッケージ配下へ移設し依存グループを整備する

## 背景 / 目的

共有ライブラリ `sincromisor-server/sincro-recognizer/` 自体には `tests/` がなく、PyTorch / NeMo 非依存の単体テスト 7 本が下流の `speech-recognizer-nemo/tests/` に間借りしている。また、ルート `pyproject.toml` に `sincro-recognizer` 単独の依存グループがなく、`full` グループにも新設サービス（`speech-translator`・`japanese-analyzer`・`sincro-recognizer`）が含まれていない。

テスト配置をパッケージ境界へ揃え、NeMo/PyTorch なしで `sincro-recognizer` 単独の高速テスト・型検査を実行できるようにする。

## 完了条件（受け入れ条件）

- [x] `speech-recognizer-nemo/tests/` にある `sincro-recognizer` 専用の単体テスト 7 ファイルと必要なフィクスチャを `sincromisor-server/sincro-recognizer/tests/` へ移設する。
- [x] ルート `pyproject.toml` に `sincro-recognizer` 依存グループを追加し、`full` グループに不足しているワークスペースメンバー（`sincro-recognizer`・`speech-translator`・`japanese-analyzer`）を揃える。
- [x] `uv run --group dev --group sincro-recognizer pytest sincromisor-server/sincro-recognizer/tests` と `uv run --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`、`ruff`、`ty`、`npm run tasks:check:structure` がすべて通過する。

## 設計判断

- `speech-recognizer-nemo/tests/fixtures/proper_nouns.csv` は `speech-recognizer-nemo` 自身のテスト（`test_speech_recognizer_nemo_worker.py` 等）からも参照されるため、両パッケージの `tests/fixtures/` で独立管理する。
- `sincro-recognizer` のテスト移設後も、NeMo 固有機能や統合結合を扱う `test_idle_cpu_offload.py`・`test_receive_buffer.py` 等は `speech-recognizer-nemo/tests/` に残す。

## スコープ境界

- 対象: `sincromisor-server/sincro-recognizer/tests/`、`sincromisor-server/speech-recognizer-nemo/tests/`（移設対象の 7 ファイル）、ルート `pyproject.toml`（および必要なら `uv.lock` の整合確認）。
- 対象外: `sincro-recognizer` の機能仕様変更、他サービスのディレクトリ構成変更。

## 実装方針

- `test_proper_noun_dictionary.py`・`test_recognition_connection.py`・`test_recognition_input.py`・`test_recognition_storage.py`・`test_recognizer_execution.py`・`test_recognizer_post_processor.py`・`test_storage_writer_failures.py` を `sincromisor-server/sincro-recognizer/tests/` へ移動し、`fixtures/proper_nouns.csv` を配置する。
- ルート `pyproject.toml` の `[dependency-groups]` を更新し、`--offline` で `uv run` が正常解決することを確認する。

## テスト

- `uv lock --offline`: PASS
- `uv run --offline --group dev --group sincro-recognizer pytest sincromisor-server/sincro-recognizer/tests`: PASS（64 passed in 1.67s）
- `uv run --offline --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`: PASS（98 passed in 19.24s）
- `uv run --offline --group dev ruff check` / `ruff format --check`（`sincro-recognizer/src`・`tests`）: PASS
- `uv run --offline --group dev --group sincro-recognizer ty check sincromisor-server/sincro-recognizer/src`: PASS
- `npm run tasks:check:structure`: PASS（`failures=0`）
- コメント点検: PASS（本番コード変更なし・テスト移設と依存設定更新のみ）

## ドキュメント同期の要否

`documents/rules/coding-py.md` の依存グループ一覧は先行タスクで同期済みのため、追加の文書更新は不要。
