# LIVoice-Simul-4B（CUDA）へ採用した量子化オプションを組み込み設定・Docker・設計を同期する

## 背景 / 目的

[LIVoice-Simul-4B（CUDA）量子化比較評価](../task-261220035104-livoice-cuda-quantization-eval/task.md) で採用と確定した weight-only 量子化方式を `speech-translator` サービスへ組み込み、16 GB 級 GPU での安定運用や省 VRAM 構成を標準の起動設定・Docker Compose から利用できるようにする。

なお、先行評価タスクで不採用と結論づいた場合は、本タスクは実装を行わず `cancelled` として閉じる。

## 完了条件（受け入れ条件）

- [x] **推論エンジンと設定境界への量子化オプション組み込み**:
    - 先行タスクで採用された方式（対象モジュール・ビット幅・ライブラリ）を [livoice_engine.py](../../../sincromisor-server/speech-translator/src/speech_translator/livoice_engine.py) および [process_argument.py](../../../sincromisor-server/speech-translator/src/speech_translator/models/process_argument.py) へ実装する。
    - 設定キー（例: `SINCRO_TRANSLATOR_QUANTIZATION` / `--quantization`、許容値と既定値は先行タスクの結論に従う）を検証し、不正値や未対応環境での暗黙フォールバックを行わず明確に失敗させる。
    - 必要な追加依存はルートの `speech-translator-cuda` 依存グループのみへ追加し、通常の `speech-translator` グループ・`full`・他サービスへ波及させない。
- [x] **Compose・Dockerfile・サンプル設定の同期**:
    - `compose/speech-translator.yml`、`examples/compose.env`、必要に応じ `Docker/speech-translator/Dockerfile` へ設定項目を同期する。
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet` および `COMPOSE_PROFILES=translate` 構成で構文エラーがないことを確認する。
- [x] **テストと実モデル検証**:
    - モデル不要の単体テスト（設定値検証、量子化適用分岐、`fake` エンジン非干渉）を追加し、`ruff check` / `ruff format --check` / `ty check` / `pytest -m "not model"` を通過する。
    - 固定リビジョン実モデル配置環境で `-m model` スモークテストおよび採用方式での VRAM・4 方向・声色 3 系統・連続入力追従の回帰確認を行う。
- [x] **設計文書・利用者案内の同期**:
    - [speech-translator.md](../../../documents/design/backend/services/speech-translator.md)、[storage.md](../../../documents/design/infrastructure/storage.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[README.md](../../../README.md) に設定項目・既定値・実測 VRAM 目安・対応 GPU 要件を同期する。

## 設計判断

- **先行評価結果の反映**: 先行タスクの結論に従い、`torchao>=0.18.0`（`speech-translator[cuda]` グループ限定）を用いた weight-only 量子化をオプトインで組み込んだ。許容値は `bf16`（既定値）・`thinker-int8`・`thinker-int4`・`int4` の 4 種類とする。
- **12 GB 級 GPU 対応の層単位転送＋量子化**: `LIVoiceEngine._initialize` で CPU 上にモデルを読み込んだ後、対象層を 1 モジュールずつ GPU へ移してから `quantize_()` を適用することで、起動時の BF16 全展開ピークを回避した。重み共有されている `thinker_model.lm_head` は対象から除外し、`int4` では形状制約のある `talker.llm_decoder`（6565×1024）のみを明示許可リストで `bf16` のまま残し、想定外の欠落や未整列層・`torchao` 欠如時は暗黙フォールバックせず失敗させる。
- **外部境界の同期**: `examples/compose.env` → `compose/speech-translator.yml`（`${SINCRO_TRANSLATOR_QUANTIZATION-bf16}` で空文字の暗黙置換を防止）→ `Docker/speech-translator/Dockerfile` → `SpeechTranslatorProcessArgument` → `SpeechTranslatorProcess` → `load_engine` → `LIVoiceEngine` → 各設計文書・`README.md` の全経路を同期した。
- **通信契約の非破壊**: WebSocket 契約（[speech-translator-websocket.md](../../../documents/design/contracts/speech-translator-websocket.md)）およびフロントエンド RTC 契約は変更していない。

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

- **Python 静的検査・型検査・モデル不要単体テスト**:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-translator` — PASS
    - `uv run --offline --locked --group dev ruff format --check sincromisor-server/speech-translator` — PASS
    - `uv run --offline --locked --group dev --group speech-translator ty check sincromisor-server/speech-translator` — PASS
    - `uv run --offline --locked --group dev --group speech-translator-cuda ty check sincromisor-server/speech-translator` — PASS
    - `uv run --offline --locked --group dev --group speech-translator pytest sincromisor-server/speech-translator/tests -m "not model" -v` — 56 passed（CLI/環境変数検証、不正値拒否、`fake` エンジンの `torch`/`torchao` 非 import、`torchao` 欠如時エラー、`thinker-int8`/`thinker-int4`/`int4` の対象範囲と `llm_decoder` 除外、欠落・想定外未整列層の拒否を含む）
- **実モデル確認（CUDA 環境・固定リビジョン `a132ea1882f9787da1471b8dc01e9df801d59fed`）**:
    - `pytest sincromisor-server/speech-translator/tests -m model -v` を 4 方式すべてで実行し通過: `bf16`（50.09 秒）、`thinker-int8`（51.00 秒）、`thinker-int4`（47.43 秒）、`int4`（48.40 秒）。
    - 本番 `LIVoiceEngine`（`quantization="int4"`）での回帰確認: `lm_head` 重み共有維持（`tied=True`）、PyTorch 予約 VRAM **7.78 GiB**、日英 4 方向（`ja2en`/`en2ja`/`ja2ja`/`en2en`）翻訳・24 kHz 出力正常、声色 4 系統（`self=0.705` / `male=0.667` / `female=0.618` / `custom=0.379` すべて対象見本が最大類似度）、連続 17.14 秒 1.0x 入力で `late=0`・`finish` 後排出 **1.19 秒** を確認した。
- **Compose・Markdown・独立レビュー**:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet` — PASS
    - `COMPOSE_PROFILES=translate docker compose --env-file examples/compose.env -f compose.yml config --quiet` — PASS
    - 変更 Markdown の Prettier 検査および `npm run tasks:fixlinks -- --check` — PASS
    - Codex による独立コード・コメントレビューを実施し、指摘された CUDA 環境での `ty check` 修正、対象モジュール欠落・未整列層の厳格検証、Compose の空文字展開修正、例外原因チェーン保持、設計文書の VRAM 指標区別、構造化ログ形式、docstring 整合を反映した。
- **未実行事項**: Docker コンテナイメージの再ビルド・コンテナ内起動確認、および Ampere（SM80/86）実機での動作確認は未実行（ホスト上の同一 `uv.lock` 環境での CUDA 実モデル検証と Compose 構文検証までを実施）。
- コメント点検: PASS

## ドキュメント同期の要否

要（`documents/design/backend/services/speech-translator.md`、`documents/design/infrastructure/storage.md`、`documents/design/infrastructure/compose.md`、`README.md`、`examples/compose.env` を同期済み）。

## 関連

- 先行タスク: [LIVoice-Simul-4B（CUDA）のweight-only量子化によるVRAM削減・速度・品質を比較評価し採用方針を決める](../task-261220035104-livoice-cuda-quantization-eval/task.md)
- 関連タスク: [translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認）](../task-261219230441-translate-e2e-verification/task.md)
