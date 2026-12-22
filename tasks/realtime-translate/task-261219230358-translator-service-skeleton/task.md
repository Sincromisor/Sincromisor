# speech-translator サービスの骨格・WebSocket契約・疑似エンジンを実装する

## 背景 / 目的

[通信契約とサービス構成](../task-261219230349-translate-contracts-and-design/task.md) に基づき、リアルタイム音声翻訳を担う Python 下流サービス `speech-translator` の骨格と MessagePack 契約モデル、および GPU・実モデルなしで動作する疑似エンジン（`fake`）を実装する。これにより、後続の CUDA 実エンジン実装と Go `sincro-rtc` 連携を並列に進められ、CI や開発環境でも軽量にプロトコル検証ができる状態を作る。

## 完了条件（受け入れ条件）

- [x] **MessagePack 契約モデルと固定データの追加**:
    - `sincromisor-server/sincro-models/` に翻訳用モデル（初期化要求、制御フレーム、下りイベント等）を追加する。
    - `sincromisor-server/sincro-rtc/internal/pipeline/protocol/testdata/generate_fixtures.py`（または翻訳用固定データ生成スクリプト）へ対応を追加し、`--check` で再現性を検証できるようにする。
- [x] **`speech-translator` ワークスペースと FastAPI/Uvicorn プロセスの新設**:
    - `sincromisor-server/speech-translator/` を新設し、ルート [pyproject.toml](../../../pyproject.toml) の `uv` ワークスペースメンバーと依存グループ `speech-translator`（`full` には含めず独立グループ）へ登録する。
    - `sincro-config` 準拠の起動引数・環境変数（待受ホスト/ポート、公開登録ホスト/ポート、Consul エージェント、エンジン選択 `SINCRO_TRANSLATOR_ENGINE=livoice|fake`、モデルディレクトリ、本文ログ制御）を実装する。
    - `/api/v1/SpeechTranslator/statuses` 死活確認、Consul 登録・正常終了時の登録解除、共通 JSONL 構造化ログ（訳文・音声・声色見本を出力しない）を実装する。
- [x] **WebSocket `/api/v1/SpeechTranslator/translate` とワーカー境界の実装**:
    - 接続直後の初期化検証（方向、任意見本音声の形式・1〜10秒長・偶数バイト検証）、16kHz モノラル s16le 生 PCM の蓄積（0.1秒単位でのエンジン投入）、遅延判定（5秒超過で `late=true`、2秒未満で `late=false` のヒステリシス）、話し終え後の残りフラッシュと正常終端（`done`）を実装する。
    - エンジンは単一ワーカースレッドで排他実行し、先行接続の後片付け完了待ち（タイムアウト時は `busy` エラー返却）と、どの終了経路でも `close()` が1回確実に呼ばれる所有権を保証する。
    - 全文出力から既送出分を除いた増分テキスト抽出と、訳文・訳音声をエンジン出力順で送出する仕組みを実装する。
- [x] **疑似エンジン（`fake`）の実装とテスト**:
    - `torch` 等の重い依存を読み込まず、入力音声に応じて決定的な訳文増分とテスト音声 PCM、終了時出力を返す `fake` エンジンを実装する。
    - 単体・WebSocket 統合テストで正常翻訳、声色見本バリデーション、排他・`busy`、遅延通知（`late`）、クライアント途中切断時の後片付け、異常系ログ秘匿を確認する。

## 設計判断

- **実エンジンからの疎結合**: `speech-translator` の通常モジュールを import しただけでは `torch` やモデル重みを読み込まない構造にし、起動時のエンジン選択で遅延読み込みする。
- **外部境界の整合**: ポート番号、環境変数名、Consul サービス名、MessagePack スキーマは先行タスクで確定した `documents/design/contracts/speech-translator-websocket.md` と `documents/design/backend/services/speech-translator.md` を正本とする。

## スコープ境界

- 対象
    - `sincromisor-server/sincro-models/`
    - `sincromisor-server/speech-translator/`（新設）
    - `pyproject.toml`、`uv.lock`
    - 固定データ生成スクリプトと固定データ（該当箇所）
    - `documents/design/backend/services/speech-translator.md`（実装詳細の同期が必要な場合）
- 今回行わないこと
    - `LIVoice-Simul-4B` の PyTorch/CUDA 実推論実装（次タスク）
    - Go `sincro-rtc` の変更（別タスク）
    - Dockerfile / Docker Compose の追加（別タスク）

## 実装方針

- 既存の [japanese-analyzer](../../../sincromisor-server/japanese-analyzer/) や [speech-extractor](../../../sincromisor-server/speech-extractor/) のプロセス構造・Consul 登録・ログ設定・WebSocket 診断パターンを踏襲する。
- `uv.lock` 更新時は既存制約（[pyproject.toml](../../../pyproject.toml) の `constraint-dependencies`）を崩さない。
- コード規約は [Python規約](../../../documents/rules/coding-py.md) と [コメント品質](../../../documents/rules/source-comments.md) に従う。

## テスト

- リポジトリルートで以下を実行し通過した。
    - `uv run --offline --group dev ruff check`（変更対象 13 ファイル: 通過）
    - `uv run --offline --group dev ruff format --check`（変更対象 13 ファイル: 通過）
    - `uv run --offline --group dev --group speech-translator ty check sincromisor-server/sincro-models sincromisor-server/speech-translator`（通過）
    - `uv run --offline --group dev --group speech-translator pytest sincromisor-server/speech-translator/tests -v`（26 件通過、切断・再接続レース対策後に 30 連続通過を確認）
    - `uv run --offline --group dev --group speech-translator python sincromisor-server/sincro-rtc/internal/translate/protocol/testdata/generate_fixtures.py --check`（通過）
    - `node_modules/.bin/prettier --check documents/design/backend/services/speech-translator.md documents/design/contracts/speech-translator-websocket.md`（通過）
- コメント点検: PASS

## ドキュメント同期の要否

要（実装で確定した起動引数・環境変数・エラーコードがある場合、`documents/design/backend/services/speech-translator.md` と `documents/design/contracts/speech-translator-websocket.md` を同期する）。

## 関連

- 先行タスク: [リアルタイム音声翻訳（translate）の通信契約とサービス構成を確定する](../task-261219230349-translate-contracts-and-design/task.md)
- 後続タスク:
    - [speech-translator に LIVoice-Simul-4B（CUDA）エンジンと声色参照機能を実装する](../task-261219230403-translator-livoice-cuda-engine/task.md)
    - [sincro-rtc に translate モードのセッション経路と音声・テロップ同期出力を実装する](../task-261219230408-sincro-rtc-translate-bridge/task.md)
