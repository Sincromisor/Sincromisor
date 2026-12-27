# text-processorのチャットバックエンドを抽象化しデプロイ時切替を実装する

## 背景 / 目的

現行の `text-processor` は `chat` モードの接続先が [MastraTextProcessorWorker](../../../sincromisor-server/text-processor/src/text_processor/mastra_worker.py) と単一の `SINCRO_PROCESSOR_MASTRA_AGENT_ID` に密結合している（[TextProcessorProcess.py](../../../sincromisor-server/text-processor/TextProcessorProcess.py)）。

[3種のチャットバックエンド切替と家族キャラクター長期記憶の設計・ADR](../../documentation/task-261228000414-chat-agent-backends-and-family-memory-design/task.md) に基づき、デプロイ時の設定で「スペシャリスト（既定・現行 Mastra）」「家族（長期記憶 Mastra）」「作業エージェント（後続タスクで接続実装）」を切り替えられるクライアント抽象と設定境界を実装する（根拠: ユーザー要求および既存契約の維持）。

## 完了条件（受け入れ条件）

- [x] `text-processor` にチャットバックエンドの抽象境界（ストリーミング応答、取消、任意の話者情報伝播、および `supports_speculative` による投機的生成の対応可否宣言）を導入していること。
- [x] デプロイ時の設定（設計文書で確定した環境変数・CLI 引数、例: `SINCRO_CHAT_BACKEND`）で `specialist`（既定）と `family` を選択でき、既存の `specialist` 選択時は従来の Mastra 契約・挙動（投機的生成、句単位配信、TTFT 診断ログ、取消処理）を完全に維持すること。
- [x] `family` 選択時は、`agent-server` の家族キャラクター用エージェントへ接続し、`TextProcessorRequest.request_message.speaker_id` 等の話者情報を設計どおり伝播できること（未設定・空値時は既定ユーザー扱い）。
- [x] 未知のバックエンド種別、または選択されたバックエンドに必要な設定が欠落している場合（`sincro` 単独起動を妨げない範囲で、設計どおり起動時または `chat` 接続時）に明確なエラーで拒否すること。
- [x] [TextProcessorProcessArgument.py](../../../sincromisor-server/text-processor/src/text_processor/models/TextProcessorProcessArgument.py)、[compose/text-processor.yml](../../../compose/text-processor.yml)、[examples/compose.env](../../../examples/compose.env)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[compose.md](../../../documents/design/infrastructure/compose.md) を同期していること。

## 設計判断

- 外部境界（環境変数）の正本対応:
    - 設定サンプル: [examples/compose.env](../../../examples/compose.env)（既定は `specialist`）
    - 受け渡し: [compose/text-processor.yml](../../../compose/text-processor.yml)
    - 解析・消費: [TextProcessorProcessArgument.py](../../../sincromisor-server/text-processor/src/text_processor/models/TextProcessorProcessArgument.py) と [TextProcessorProcess.py](../../../sincromisor-server/text-processor/TextProcessorProcess.py)
- `sincro` モード（`PokeTextProcessorWorker`）はチャットバックエンド設定に依存させず、既存の単独起動・動作を維持する。
- `worker`（`hermes-agent` 向け OpenAI 互換クライアント）の実体実装は [hermes-agent向け作業エージェントバックエンド](../task-261228000432-chat-worker-backend-hermes-adapter/task.md) で追加するため、本タスクでは拡張点と設定検証の土台を揃える。
- `sincro-models` の MessagePack 契約を変更しない（既存 `ChatMessage.speaker_id` / `speaker_name` を利用する範囲に留める）。

## スコープ境界

- **対象**:
    - `sincromisor-server/text-processor/` 配下の引数モデル、チャットバックエンド抽象・ファクトリ、Mastra クライアント/ワーカー整理、`TextProcessorProcess.py`
    - `sincromisor-server/text-processor/tests/` の単体テスト追加・更新
    - `compose/text-processor.yml`、`examples/compose.env`
    - `documents/design/backend/services/text-processor.md`、`documents/design/infrastructure/compose.md`
- **非対象**:
    - `hermes-agent` 向け OpenAI 互換バックエンドの実装と任意配備（別タスク）
    - `agent-server` 側の家族記憶実装（別タスク）
    - `sincro-rtc` やフロントエンドの通信契約変更

## 実装方針

- [mastra_worker.py](../../../sincromisor-server/text-processor/src/text_processor/mastra_worker.py) から `SpeechPhrases` 句分割・TTFT 計測・投機制御などの共通処理をチャットワーカー基盤へ切り出し、個別バックエンドはクライアントアダプタとして差し替えられる構成にする。
- `MastraClient` には家族エージェント向けのエージェント ID 切替と任意の話者メタデータ送信を追加し、既存の `normal.sse` / `length.sse` / `error.sse` 固定データ試験をそのまま維持する。

## テスト

`sincromisor-server/text-processor/`（または該当 uv グループ）で次を実行する。

```sh
uv run --no-config --group text-processor ruff check sincromisor-server/text-processor
uv run --no-config --group text-processor ruff format --check sincromisor-server/text-processor
uv run --no-config --group text-processor ty check sincromisor-server/text-processor
uv run --no-config --group text-processor pytest sincromisor-server/text-processor/tests
```

追加テストで以下を検証する。

- 既定値で `specialist` バックエンドが選ばれ、既存の Mastra ストリーム・投機的生成・レイテンシログ試験がすべて通過すること。
- `family` バックエンド選択時に家族エージェント ID への接続と話者情報伝播が行われること。
- 未知バックエンドや必須設定不足時のエラー拒否、および `sincro` エンドポイントへの非影響。

あわせてリポジトリルートで `npm run tasks:check:structure`、`npm run infra:test:compose`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。チャットバックエンド切替の設定項目・既定値・構成を [text-processor.md](../../../documents/design/backend/services/text-processor.md) と [compose.md](../../../documents/design/infrastructure/compose.md) へ同期済み。

## 確認結果

- `uv run --group dev ruff check`（今回変更・新規作成の全 Python ファイルおよび `sincromisor-server/text-processor/tests`）: PASS（`sincromisor-server/text-processor` 全体実行時は未変更の既存 `PokeText` / `PokeTextProcessorWorker` / `TextProcessor/__init__.py` に既存の `N999` が 4 件残存）
- `uv run --group dev ruff format --check sincromisor-server/text-processor`: PASS（23 files already formatted）
- `uv run --group dev --group text-processor ty check sincromisor-server/text-processor`: PASS（All checks passed）
- `uv run --group dev --group text-processor pytest sincromisor-server/text-processor/tests`: PASS（91 passed）
- `uv run --no-config --group dev --group text-processor pytest sincromisor-server/text-processor/tests`: PASS（91 passed）
- `npm run infra:test:compose`: PASS（16/16 passed）
- `docker compose --env-file examples/compose.env config --quiet`: PASS（`SINCRO_CHAT_BACKEND=specialist` / `SINCRO_PROCESSOR_FAMILY_AGENT_ID=sincromisor-family` の展開を確認）
- `npm run tasks:check:structure`: PASS（`backend-structure: strict=9, warnings=0, failures=0`）
- `node_modules/.bin/prettier --check`（変更した Markdown 3 ファイル）および `npm run tasks:fixlinks -- --check`: PASS
- コメント点検: PASS

## 関連

- 依存タスク: [3種のチャットバックエンド切替と家族キャラクター長期記憶の設計・ADR](../../documentation/task-261228000414-chat-agent-backends-and-family-memory-design/task.md)
- 後続タスク: [hermes-agent向け作業エージェントバックエンドと任意配備](../task-261228000432-chat-worker-backend-hermes-adapter/task.md)
- 並列タスク: [agent-server家族長期記憶ストア](../task-261228000424-agent-server-family-memory-store/task.md)
