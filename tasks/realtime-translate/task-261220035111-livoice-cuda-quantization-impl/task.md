# LIVoice-Simul-4B（CUDA）へ採用した量子化オプションを組み込み設定・Docker・設計を同期する

## 背景 / 目的

[LIVoice-Simul-4B（CUDA）量子化比較評価](../task-261220035104-livoice-cuda-quantization-eval/task.md) で採用と確定した weight-only 量子化方式を `speech-translator` サービスへ組み込み、16 GB 級 GPU での安定運用や省 VRAM 構成を標準の起動設定・Docker Compose から利用できるようにする。

なお、先行評価タスクで不採用と結論づいた場合は、本タスクは実装を行わず `cancelled` として閉じる。

## 完了条件（受け入れ条件）

- [ ] **推論エンジンと設定境界への量子化オプション組み込み**:
    - 先行タスクで採用された方式（対象モジュール・ビット幅・ライブラリ）を [livoice_engine.py](../../../sincromisor-server/speech-translator/src/speech_translator/livoice_engine.py) および [process_argument.py](../../../sincromisor-server/speech-translator/src/speech_translator/models/process_argument.py) へ実装する。
    - 設定キー（例: `SINCRO_TRANSLATOR_QUANTIZATION` / `--quantization`、許容値と既定値は先行タスクの結論に従う）を検証し、不正値や未対応環境での暗黙フォールバックを行わず明確に失敗させる。
    - 必要な追加依存はルートの `speech-translator-cuda` 依存グループのみへ追加し、通常の `speech-translator` グループ・`full`・他サービスへ波及させない。
- [ ] **Compose・Dockerfile・サンプル設定の同期**:
    - `compose/speech-translator.yml`、`examples/compose.env`、必要に応じ `Docker/speech-translator/Dockerfile` へ設定項目を同期する。
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet` および `COMPOSE_PROFILES=translate` 構成で構文エラーがないことを確認する。
- [ ] **テストと実モデル検証**:
    - モデル不要の単体テスト（設定値検証、量子化適用分岐、`fake` エンジン非干渉）を追加し、`ruff check` / `ruff format --check` / `ty check` / `pytest -m "not model"` を通過する。
    - 固定リビジョン実モデル配置環境で `-m model` スモークテストおよび採用方式での VRAM・4 方向・声色 3 系統・連続入力追従の回帰確認を行う。
- [ ] **設計文書・利用者案内の同期**:
    - [speech-translator.md](../../../documents/design/backend/services/speech-translator.md)、[storage.md](../../../documents/design/infrastructure/storage.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[README.md](../../../README.md) に設定項目・既定値・実測 VRAM 目安・対応 GPU 要件を同期する。

## 設計判断

- **先行評価結果の反映**: 採用する量子化ライブラリ、対象モジュール（`thinker_model` 部分適用か全体適用か）、既定値（`bf16` 既定でオプトインか、量子化既定か）は先行タスクの結論をそのまま正本とする。
- **外部境界の同期**: 設定キーを追加する場合は `examples/compose.env` → `compose/speech-translator.yml` → `SpeechTranslatorProcessArgument` → `LIVoiceEngine` → 設計文書の全経路を 1 コミットで同期する。
- **通信契約の非破壊**: WebSocket 契約（[speech-translator-websocket.md](../../../documents/design/contracts/speech-translator-websocket.md)）およびフロントエンド RTC 契約は変更しない。

## スコープ境界

- 対象
    - `sincromisor-server/speech-translator/`（設定・エンジン・必要最小限の `vendor/livoice` 互換調整・テスト）
    - `pyproject.toml` / `uv.lock`（`speech-translator-cuda` グループのみ）
    - `compose/speech-translator.yml`、`examples/compose.env`、`Docker/speech-translator/Dockerfile`（必要な場合）
    - `documents/design/backend/services/speech-translator.md`、`documents/design/infrastructure/storage.md`、`documents/design/infrastructure/compose.md`、`README.md`
- 今回行わないこと
    - フロントエンド UI や `sincro-rtc` の変更
    - 事前量子化済みモデル重みの再配布・独自保存形式の追加
    - チャット構成（Parakeet / Gemma 4）側の VRAM 削減

## 実装方針

- 既存の設定解決パターン（[process_argument.py](../../../sincromisor-server/speech-translator/src/speech_translator/models/process_argument.py)）および CUDA 遅延 import パターン（[livoice_engine.py](../../../sincromisor-server/speech-translator/src/speech_translator/livoice_engine.py)）に従い、モデル不要テストで `torch` や量子化ライブラリを import しない構造を保つ。
- Docker ビルドやコンテナ疎通を行う場合は [Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従ってディスク容量確認と後片付けを行う。

## テスト

- Python 検査（モデル不要）:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-translator`
    - `uv run --offline --locked --group dev ruff format --check sincromisor-server/speech-translator`
    - `uv run --offline --locked --group dev --group speech-translator ty check sincromisor-server/speech-translator`
    - `uv run --offline --locked --group dev --group speech-translator pytest sincromisor-server/speech-translator/tests -m "not model" -v`
- 実モデル確認（CUDA 環境）:
    - `SINCRO_TRANSLATOR_MODEL_DIR=volumes/translator-models` での `-m model` スモークテストおよび採用方式での VRAM・4 方向・声色・連続追従確認
- Compose・Markdown 検査:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
    - `COMPOSE_PROFILES=translate docker compose --env-file examples/compose.env -f compose.yml config --quiet`
    - 変更 Markdown の Prettier 検査および `npm run tasks:fixlinks -- --check`

## ドキュメント同期の要否

要（`documents/design/backend/services/speech-translator.md`、`documents/design/infrastructure/storage.md`、`documents/design/infrastructure/compose.md`、`README.md`、`examples/compose.env` を同期する）。

## 関連

- 先行タスク: [LIVoice-Simul-4B（CUDA）のweight-only量子化によるVRAM削減・速度・品質を比較評価し採用方針を決める](../task-261220035104-livoice-cuda-quantization-eval/task.md)
- 関連タスク: [translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認）](../task-261219230441-translate-e2e-verification/task.md)
