# GPU音声認識からReazonSpeech選択を撤去しParakeetへ一本化する

## 背景 / 目的

GPU 音声認識はすでに DeNA 版 Parakeet が配布既定となっており、精度・長尺確定時間・VRAM 消費・INT8 量子化対応のいずれでも旧 ReazonSpeech（`nemo`）より優位である。現在も `SINCRO_RECOGNIZER_MODEL` によるモデル切替、`reazonspeech-nemo-asr` の Git 直接依存、Dockerfile の `model-guard` ステージやモデル別分岐が残り、保守・ビルド・利用者案内の複雑化要因となっている。

本タスクでは GPU 音声認識から ReazonSpeech（`nemo`）選択を撤去し、Parakeet へ一本化する。

## 完了条件（受け入れ条件）

- [x] **Python 実装・依存からの ReazonSpeech 撤去**:
    - [sincromisor-server/speech-recognizer-nemo/pyproject.toml](../../../sincromisor-server/speech-recognizer-nemo/pyproject.toml) から `reazonspeech-nemo-asr` 依存と Git ソース指定を削除し、`uv lock` で `uv.lock` を更新する（Parakeet 実行に必要な `nemo-toolkit[asr]` は維持する）。
    - [SpeechRecognizerNemoProcess.py](../../../sincromisor-server/speech-recognizer-nemo/SpeechRecognizerNemoProcess.py)、`SpeechRecognizerNemoProcessArgument.py`、および `src/speech_recognizer_nemo/SpeechRecognizerNemo/` から ReazonSpeech（`model == "nemo"`）分岐と専用ワーカー・不要になった互換検証（`nemo` + `int8` 拒否など）を削除し、Parakeet 専用として簡素化する。
    - `sincromisor-server/speech-recognizer-nemo/tests/` の ReazonSpeech 固有テストを削除・整理し、Parakeet 経路の単体テストが通る状態にする。
- [x] **Docker / Compose / 監査スクリプトの簡素化**:
    - [Docker/speech-recognizer-nemo/Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile) から `model-guard` ステージ、`SINCRO_RECOGNIZER_MODEL` ビルド引数・環境変数、および ReazonSpeech の Git 取得専用だった `git` パッケージ導入を削除する。
    - [compose/speech-recognizer.yml](../../../compose/speech-recognizer.yml) から `SINCRO_RECOGNIZER_MODEL` のビルド引数・環境変数を削除し、イメージ名は `${SINCRO_REGISTRY_NAME}/speech-recognizer-parakeet:latest` を固定指定する。
    - [scripts/docker-images-audit.mjs](../../../scripts/docker-images-audit.mjs) と関連テストから `nemo` モデル巡回を削除する。
- [x] **設定例・README・設計文書の同期**:
    - [examples/compose.env](../../../examples/compose.env) から `SINCRO_RECOGNIZER_MODEL` を削除する。
    - [README.md](../../../README.md)（「GPU音声認識モデルを切り替える」節の整理）、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[storage.md](../../../documents/design/infrastructure/storage.md) を Parakeet 一本化に合わせて更新する。
- [x] **対象検査の通過**:
    - Compose 構成検証、Python 静的検査・型検査・単体テスト、Node テスト、Markdown 整形・リンク検査が通過する。

## 設計判断

- **破壊的変更の明示**: 環境変数 `SINCRO_RECOGNIZER_MODEL` および CLI 引数 `--model`（`nemo` 選択）を廃止する。Parakeet 既存の推論精度（`SINCRO_RECOGNIZER_PRECISION` = `bf16` / `int8` / `fp32`）・暫定処理（`SINCRO_RECOGNIZER_PARTIAL_MODE`）・アイドル退避・固有名詞辞書/文脈補強/N-best 再順位付けは維持する。
- **パッケージ名・イメージ名の維持**: `nemo-toolkit[asr]` は Parakeet の推論基盤として引き続き利用するため、`speech-recognizer-nemo` のディレクトリ・パッケージ名・エントリーポイント名の大規模リネームは行わない。また配布イメージ名は既存の `speech-recognizer-parakeet:latest` を固定して既存公開フローへの不要な破壊を避ける。

## スコープ境界

- 対象
    - `sincromisor-server/speech-recognizer-nemo/`、`uv.lock`
    - `Docker/speech-recognizer-nemo/Dockerfile`、`compose/speech-recognizer.yml`
    - `scripts/docker-images-audit.mjs` および関連テスト
    - `examples/compose.env`、`README.md`、`documents/design/` の関連文書
- 今回行わないこと
    - `speech-recognizer-nemo` パッケージ・ディレクトリ自体の改名
    - `utils/asr-comparison/` 内の ReazonSpeech 参照削除（別タスク `task-261220192338-remove-asr-comparison-tools` で丸ごと撤去）
    - `speech-recognizer-cpu`（Kodama）の変更

## 実装方針

- `SpeechRecognizerNemo` 内に Parakeet と共用している関数・型（正規化やデコード補助など）があれば、削除前に参照元を `rg` で確認し、Parakeet 側へ残すべき処理だけを引き継ぐ。
- `Docker/speech-recognizer-nemo/Dockerfile` から `git` を外す前に、他の依存パッケージ（`uv.lock` の `speech-recognizer-nemo` グループ内）に Git 取得が必要なものが残っていないことを確認する。

## テスト

- Python 検査・単体テスト:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev ty check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`
- Compose・Node テスト:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
    - `node --test scripts/tests/docker-images-audit.test.mjs scripts/tests/recognizer-layout-compose.test.mjs`
- Markdown 整形・リンク検査:
    - 変更対象ファイルへの `node_modules/.bin/prettier --check` と `npm run tasks:fixlinks -- --check`

## ドキュメント同期の要否

要。`examples/compose.env`、`README.md`、`documents/design/backend/services/speech-recognizer.md`、`documents/design/infrastructure/compose.md`、`documents/design/infrastructure/storage.md` を同期する。

## 実施・確認結果

- `sincromisor-server/speech-recognizer-nemo/pyproject.toml` と `uv.lock` から `reazonspeech-nemo-asr` の Git 依存を削除し、`src/speech_recognizer_nemo/SpeechRecognizerNemo/`・`test_nemo_stages.py`・`test_speech_recognizer_nemo_worker.py` を撤去して Parakeet 専用へ一本化した。
- `Docker/speech-recognizer-nemo/Dockerfile` から `model-guard` ステージと `SINCRO_RECOGNIZER_MODEL` 引数を削除し、全 Python 7 サービスの Dockerfile から ReazonSpeech 取得専用だった `git` パッケージ導入を削除した。
- `compose/speech-recognizer.yml`（イメージ名を `speech-recognizer-parakeet:latest` に固定）、`scripts/docker-images-audit.mjs`、`examples/compose.env`、`README.md`、関連設計文書・ガイド（`speech-recognizer.md` / `compose.md` / `storage.md` / `audio-pipeline-websocket.md` / `proper-noun-dictionary.md`）を同期した。
- 確認結果:
    - `uv run --offline --locked --group dev ruff check --ignore N999 sincromisor-server/speech-recognizer-nemo`: PASS（`N999` は既存の `SpeechRecognizerNemoProcessArgument.py` モジュール名由来）
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check sincromisor-server/speech-recognizer-nemo`: PASS
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`: 162/162 PASS
    - `current` / `cpu-chat` での `docker compose config --quiet` および `node --test scripts/tests/docker-images-audit.test.mjs scripts/tests/recognizer-layout-compose.test.mjs`: 10/10 PASS
    - Markdown Prettier 整形および `npm run tasks:fixlinks -- --check`: PASS
