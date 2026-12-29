# RTCシグナリング認可とセッション所有者検証を実装する

## 背景 / 目的

[sincro-rtc WebAuthn認証・セッション・ユーザー管理HTTP API](../task-261228012007-sincro-rtc-passkey-auth-http-api/task.md) で構築したセッション認証を WebRTC シグナリング入口（[internal/signaling](../../../sincromisor-server/sincro-rtc/internal/signaling)）へ接続し、未認証での会話開始や他ユーザーのセッション乗っ取りを防止する（根拠: ユーザー要求および公開通信契約・セキュリティ境界の確立）。

本タスクは [フロントエンドのRTC契約](../../../documents/design/contracts/frontend-rtc.md) への破壊的変更（`config.json` への `authMode` 追加および `/offer`・`/candidate` の HTTP 401/403 契約）を含むため、Go 側とフロントエンドの RTC 契約受入層を同時に更新する。

## 完了条件（受け入れ条件）

- [x] `GET /api/v1/RTCSignalingServer/config.json` が `authMode`（`"disabled"` または `"passkey"`）を返すよう拡張し、フロントエンドの RTC 設定パーサー（`sincromisor-frontend/src/features/rtc/`）を同時に更新していること。
- [x] `SINCRO_AUTH_MODE=passkey` 時、`POST /api/v1/RTCSignalingServer/offer` と `POST /api/v1/RTCSignalingServer/candidate` に有効な `sincro_session` Cookie を必須とし、未認証は HTTP 401、権限外モード（例: 非 `admin` の `echo` / `playback`）や他ユーザー所有 `session_id` への更新 Offer・ICE 候補送信は HTTP 403 で拒否すること。
- [x] 初回 Offer 受理時に検証済みセッションから確定した `(user_id, display_name, role)` を RTC セッションへ固定（`disabled` 時は `local-default` / `""` / `member`）し、ブラウザーからの自己申告フィールドは未知キーとして HTTP 400 で拒否すること。`POST .../diagnostics` は認証不要のまま維持すること。
- [x] フロントエンドの RTC クライアントが `/offer`・`/candidate` の HTTP 401 / 403 を自動再試行しない回復不能な認証/認可失敗として分類・通知でき、既定 `disabled` 構成の既存 RTC テストに回帰がないこと。
- [x] 破壊的変更の内容を [frontend-rtc.md](../../../documents/design/contracts/frontend-rtc.md) および [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md) へ同期していること。

## 設計判断

- 高リスク変更（公開通信契約・セッション所有権）のため、セッション作成時の所有者固定・更新 Offer / Candidate 時の所有者照合・再試行禁止境界を Go と TypeScript の契約テスト双方で検証する。
- セッションの認証済み識別子を `text-processor` / `agent-server` へ渡す MessagePack 変更は [音声パイプライン話者ID・ロール伝播](../../backend/task-261228012008-pipeline-authenticated-speaker-role-propagation/task.md) へ、ログイン画面 UI は [フロントエンドPasskey認証ページ](../../frontend/task-261228012008-frontend-passkey-auth-page-and-talk-guard/task.md) へ分離し、本タスクではシグナリング契約とセッション所有者境界を確定させる。

## スコープ境界

- **対象**:
    - `sincromisor-server/sincro-rtc/internal/signaling/`、`internal/rtc/`（セッション所有者情報保持と認可検査）およびテスト
    - `sincromisor-frontend/src/features/rtc/`（`config.json` の `authMode` 受理、401/403 の非再試行エラー分類）および単体テスト
    - `documents/design/contracts/frontend-rtc.md`、`documents/design/backend/services/sincro-rtc.md`
- **非対象**:
    - `sincro-models`・`internal/pipeline`・`text-processor` の MessagePack 変更（後続タスク）
    - `/auth/`・`/admin/` ページ UI 実装（後続タスク）

## テスト

Go 側（`sincromisor-server/sincro-rtc/`）:

```sh
gofmt -l cmd internal
go vet ./...
go test ./internal/signaling/... ./internal/rtc/...
```

フロントエンド側（`sincromisor-frontend/`）:

```sh
../node_modules/.bin/biome check src/features/rtc
npm run typecheck
npm run test -- src/features/rtc
```

単体テストで以下を検証する。

- `passkey` 時の未認証 401、権限外モード 403、別ユーザーによる更新 Offer / Candidate の 403、および本人セッションの正常継続。
- `disabled` 時の従来どおりの無認証通過、`diagnostics` の無認証維持、およびフロントエンド RTC クライアントでの 401/403 非再試行。

あわせてリポジトリルートで `npm run tasks:check:structure`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。破壊的変更（`config.json` の `authMode` 追加、`/offer`・`/candidate` の 401/403 契約）を [frontend-rtc.md](../../../documents/design/contracts/frontend-rtc.md) と [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md) へ同期する。

## 確認結果

- Go 側（`sincromisor-server/sincro-rtc/`）: `gofmt -l cmd internal`（差分なし）、`go vet ./...`（PASS）、`go test -race ./internal/signaling/... ./internal/rtc/datachannel ./internal/rtc/network`（PASS）、`go test -race ./internal/rtc -run 'Test(ManagerEnforcesSessionOwnership|ManagerRejects|Revision|Lifecycle|Readiness|Recovery)'`（PASS）。サンドボックス内に非ループバック IPv4 NIC がないため、実 ICE host candidate を要する既存のローカルピア試験 12 件は環境制約で対象外。
- フロントエンド側（`sincromisor-frontend/`）: `biome check src/features/rtc`（エラーなし）、`npm run typecheck`（PASS）、`npm run test -- src/features/rtc src/app/controller`（27 ファイル 209 テスト PASS）。
- リポジトリルート: `npm run tasks:check:structure`（frontend strict=5・backend strict=14、warnings=0, failures=0）、Prettier、`npm run tasks:fixlinks -- --check`（PASS）。
- コメント点検: PASS（新規 `SessionOwner`・`SessionAuthenticator`・`rtcAuthFailure.ts` の契約コメントと変更理解範囲を確認）。

## 関連

- 依存タスク: [sincro-rtc WebAuthn認証・セッション・ユーザー管理HTTP API](../task-261228012007-sincro-rtc-passkey-auth-http-api/task.md)
- 後続タスク:
    - [音声パイプライン認証済み話者ID・ロール伝播](../../backend/task-261228012008-pipeline-authenticated-speaker-role-propagation/task.md)
    - [フロントエンドPasskey認証ページと会話画面連携](../../frontend/task-261228012008-frontend-passkey-auth-page-and-talk-guard/task.md)
