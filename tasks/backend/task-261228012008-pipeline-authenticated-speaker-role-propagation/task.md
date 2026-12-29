# 音声パイプラインに認証済み話者IDとロールの伝播契約を実装する

## 背景 / 目的

[RTCシグナリング認可とセッション所有者検証](../../sincro-rtc/task-261228012008-sincro-rtc-signaling-auth-and-session-ownership/task.md) で RTC セッションへ固定した認証済み `(user_id, display_name, role)` を、`sincro-rtc` → `text-processor` → `agent-server` の音声パイプライン全体へ改竄不能に伝播する（根拠: ユーザー要求および家族記憶・`guest` 書き込み制限の実運用要件）。

本タスクは [音声パイプラインのWebSocket契約](../../../documents/design/contracts/audio-pipeline-websocket.md) の破壊的変更（`TextProcessorRequest` への `speaker_role` 追加）を含むため、`sincro-models`・`sincro-rtc`・`text-processor`・互換性固定データを同一タスクで同時更新する。

## 完了条件（受け入れ条件）

- [x] [TextProcessorRequest.py](../../../sincromisor-server/sincro-models/src/sincro_models/TextProcessorRequest.py) へ `speaker_role: str`（固定語彙 `"admin"` / `"member"` / `"guest"`）を追加し、未知値を検証で拒否すること。`VoiceSynthesizer` 契約（`TextProcessorResult` / `VoiceSynthesizerChunk`）は変更しないこと。
- [x] `sincro-rtc` の [internal/pipeline](../../../sincromisor-server/sincro-rtc/internal/pipeline) が、セッション所有者の確定済み `user_id` を `ChatMessage.speaker_id`、`display_name` を `ChatMessage.speaker_name`、`role` を `TextProcessorRequest.speaker_role` へ設定して送出すること（`SINCRO_AUTH_MODE=disabled` 時は `local-default` / `""` / `"member"`）。
- [x] 互換性固定データ（`sincromisor-server/sincro-rtc/internal/pipeline/protocol/testdata/*.msgpack` および `manifest.json`）を再生成し、`generate_fixtures.py --check` および Go / Python 往復復号テストが通過すること。
- [x] `text-processor`（[chat_backend.py](../../../sincromisor-server/text-processor/src/text_processor/chat_backend.py)・[chat_worker.py](../../../sincromisor-server/text-processor/src/text_processor/chat_worker.py)・[mastra_client.py](../../../sincromisor-server/text-processor/src/text_processor/mastra_client.py)）が `TextProcessorRequest.speaker_role` を `ChatTurnInput` 経由で受け取り、`family` バックエンド呼び出し時に `X-Sincro-Speaker-Role` ヘッダーへ転送すること（`specialist` / `worker` バックエンドと `sincro` モードへ非影響）。
- [x] 破壊的変更の内容を [audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md) および [text-processor.md](../../../documents/design/backend/services/text-processor.md) へ同期していること。

## 設計判断

- `ChatMessage` へ `speaker_role` を追加せず `TextProcessorRequest` へ追加することで、DataChannel `text_ch` や `VoiceSynthesizer` への波及を避けつつ、`agent-server` が既に実装済みの `X-Sincro-Speaker-Id` / `X-Sincro-Speaker-Name` / `X-Sincro-Speaker-Role` 境界と直結させる。
- 複数言語（Go / Python）をまたぐ破壊的契約変更のため、互換性固定データの生成検証と往復テストを必須とする。

## スコープ境界

- **対象**:
    - `sincromisor-server/sincro-models/src/sincro_models/TextProcessorRequest.py` およびテスト
    - `sincromisor-server/sincro-rtc/internal/pipeline/`、`internal/pipeline/protocol/`（固定データ含む）、`internal/rtc/` 接続部およびテスト
    - `sincromisor-server/text-processor/src/text_processor/` およびテスト
    - `documents/design/contracts/audio-pipeline-websocket.md`、`documents/design/backend/services/text-processor.md`
- **非対象**:
    - `VoiceSynthesizer`・`SpeechExtractor`・`SpeechRecognizer` の契約変更
    - `agent-server` の変更（`X-Sincro-Speaker-*` 解析と `guest` 抑止は実装済み）
    - フロントエンド UI 変更

## テスト

Python 側（リポジトリルート）:

```sh
uv run --group dev ruff check sincromisor-server/sincro-models sincromisor-server/text-processor/src/text_processor/chat_backend.py sincromisor-server/text-processor/src/text_processor/chat_worker.py sincromisor-server/text-processor/src/text_processor/mastra_client.py sincromisor-server/text-processor/tests
uv run --group dev ruff format --check sincromisor-server/sincro-models sincromisor-server/text-processor
uv run --group dev --group text-processor ty check sincromisor-server/sincro-models sincromisor-server/text-processor
uv run --group dev --group text-processor pytest sincromisor-server/text-processor/tests
uv run --group dev --group text-processor python sincromisor-server/sincro-rtc/internal/pipeline/protocol/testdata/generate_fixtures.py --check
```

Go 側（`sincromisor-server/sincro-rtc/`）:

```sh
gofmt -l internal
go vet ./...
go test ./internal/pipeline/... ./internal/rtc/...
```

あわせてリポジトリルートで `npm run tasks:check:structure`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。破壊的変更（`TextProcessorRequest.speaker_role` 追加と `X-Sincro-Speaker-Role` 転送）を [audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md) と [text-processor.md](../../../documents/design/backend/services/text-processor.md) へ同期する。

## 確認結果

- Python 側: `generate_fixtures.py --check`（PASS）、変更ファイル向け `ruff check` / `ruff format --check`（PASS。未変更の `sincro-models` 他 6 ファイルには既存の N999 警告のみ）、`ty check sincromisor-server/sincro-models sincromisor-server/text-processor`（PASS）、`pytest sincromisor-server/sincro-models/tests sincromisor-server/text-processor/tests`（182/182 PASS）。
- Go 側（`sincromisor-server/sincro-rtc/`）: `gofmt -l internal`（差分なし）、`go vet ./...`（PASS）、`go test -race ./internal/pipeline/...`（PASS）、`go test -race ./internal/rtc -run 'Test(ManagerEnforcesSessionOwnership|ManagerRejects|Revision|Lifecycle|Readiness|Recovery)'`（PASS）。
- リポジトリルート: `npm run tasks:check:structure`（backend strict=15, warnings=0, failures=0）、Prettier、`npm run tasks:fixlinks -- --check`（PASS）。
- コメント点検: PASS（`TextProcessorRequest`・`SpeakerIdentity`・`normalize_speaker_role` のコメントと変更理解範囲を確認）。

## 関連

- 依存タスク: [RTCシグナリング認可とセッション所有者検証](../../sincro-rtc/task-261228012008-sincro-rtc-signaling-auth-and-session-ownership/task.md)
- 関連設計: [Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md)
