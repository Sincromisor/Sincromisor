# sincro-rtcの家族記憶管理プロキシとagent-serverのロール認可連携を実装する

## 背景 / 目的

[Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md) に従い、`agent-server` の `127.0.0.1:4111` 非公開原則と `SINCRO_AGENT_ADMIN_TOKEN` 非露出を維持したまま、管理者がブラウザー（`/admin/`）から家族記憶とメンバー情報をメンテナンスできる内部認可プロキシ経路を実装する（根拠: ユーザー要求およびセキュリティ境界の確立）。

## 完了条件（受け入れ条件）

- [x] `sincro-rtc` に `/api/v1/admin/family-memory/*` エンドポイント群（`agent-server` の `/api/sincro/family-memory/items`・`/members` へ対応）を実装し、`SINCRO_AUTH_MODE=passkey` かつ `admin` ロールの認証済みセッションのみを許可すること（未認証 401、非 `admin` 403、`disabled` 時は 404/403 フェイルクローズ）。
- [x] `sincro-rtc` のプロキシ転送時に、内部設定から取得した `Authorization: Bearer <SINCRO_AGENT_ADMIN_TOKEN>`、`X-Sincro-Speaker-Role: admin`、および `X-Sincro-Admin-User-Id: <actor_user_id>` を付与して `SINCRO_AUTH_AGENT_SERVER_URL`（既定 `http://agent-server:4111`）へ中継し、ブラウザーの `Cookie` や他ヘッダーを転送せず、応答・エラー・ログへトークンや内部 URL を一切露出させないこと。
- [x] `agent-server` の [adminAuth.ts](../../../sincromisor-server/agent-server/src/mastra/familyMemory/adminAuth.ts)（`authorizeFamilyMemoryAdmin`）を更新し、既存の SimpleAuth 検証に加えて `X-Sincro-Speaker-Role` が付与された場合は `admin` 以外を HTTP 403 で拒否し、`X-Sincro-Admin-User-Id`（検証済み形式）を監査ログ `family_memory_admin` へ相関記録すること（ホスト直接 `127.0.0.1:4111`＋SimpleAuth の既存運用は維持）。
- [x] `sincro-rtc` へ `SINCRO_AUTH_AGENT_SERVER_URL` および内部管理者トークン参照（`compose/sincro-rtc.yml`・`examples/compose.env`、既存 `service-auth` または環境変数との整合）を配線し、`chat` プロファイル未起動時でも `sincro-rtc` 単体起動を妨げないこと（未起動時に該当管理 API のみ 502/503 を返す）。
- [x] [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[compose.md](../../../documents/design/infrastructure/compose.md) を同期していること。

## 設計判断

- 外部境界（環境変数・認証情報）の正本対応:
    - 設定サンプル: [examples/compose.env](../../../examples/compose.env)
    - 受け渡し: [compose/sincro-rtc.yml](../../../compose/sincro-rtc.yml)（`SINCRO_AGENT_ADMIN_TOKEN` 未明示時に `service-auth` ボリュームから読み取る既存の初期化規約と整合させる）
    - 消費: `sincro-rtc` の管理者プロキシおよび `agent-server` の `adminAuth.ts`
- `sincro-rtc` は許可済みパス（`/items`, `/items/:id`, `/members`, `/members/:userId`）と許可メソッドのみを明示的に中継し、Mastra Studio や任意 `/api/*` への汎用リバースプロキシにしない。

## スコープ境界

- **対象**:
    - `sincromisor-server/sincro-rtc/internal/auth/`（または `internal/signaling/`）の家族記憶管理プロキシ、設定、単体テスト
    - `sincromisor-server/agent-server/src/mastra/familyMemory/adminAuth.ts`、`adminAudit.ts`、`logging.ts`、単体テスト
    - `compose/sincro-rtc.yml`、`examples/compose.env`
    - `documents/design/backend/services/sincro-rtc.md`、`documents/design/backend/services/agent-server.md`、`documents/design/infrastructure/compose.md`
- **非対象**:
    - ブラウザー側の `/admin/` UI 実装（後続タスク）
    - 音声パイプライン（`text-processor`）の変更（別タスク）

## テスト

Go 側（`sincromisor-server/sincro-rtc/`）:

```sh
gofmt -l cmd internal
go vet ./...
go test ./internal/auth/... ./internal/config/...
```

AgentServer 側（`sincromisor-server/agent-server/`）:

```sh
npm run check
npm test
npm run build
```

単体・結合テストで以下を検証する。

- スタブ `agent-server` に対し、`admin` セッションのみ許可・`member`/`guest` は 403・未認証は 401・`disabled` は 404/403 となること、許可外パス拒否、Cookie 非転送、`Authorization` と `X-Sincro-Admin-User-Id` の付与。
- `agent-server` 側で `X-Sincro-Speaker-Role: member` の 403 拒否、`admin`＋`X-Sincro-Admin-User-Id` の監査ログ相関、既存 SimpleAuth 直接利用の非回帰。

あわせてリポジトリルートで `npm run tasks:check:structure`、`npm run infra:test:compose`、`docker compose --env-file examples/compose.env config --quiet`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。管理プロキシの経路・設定・監査ログ相関項目を [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[compose.md](../../../documents/design/infrastructure/compose.md) へ同期する。

## 確認結果

- Go 側（`sincromisor-server/sincro-rtc/`）: `gofmt -l cmd internal`（差分なし）、`go vet ./...`（PASS）、`go test -race ./internal/auth/... ./internal/config/...`（PASS）。
- AgentServer 側（`sincromisor-server/agent-server/`）: `npm run check`（PASS）、`npm test`（47/47 PASS）、`npm run build`（PASS）。
- リポジトリルート: `npm run tasks:check:structure`（backend strict=5, warnings=0, failures=0）、`npm run infra:test:compose`（18/18 PASS）、`docker compose --env-file examples/compose.env -f compose.yml config --quiet`（PASS）、Prettier、`npm run tasks:fixlinks -- --check`（PASS）。
- コメント点検: PASS（新規 `FamilyMemoryProxy` と `authorizeFamilyMemoryAdmin` の役割・制約・セキュリティ境界コメントを確認）。

## 関連

- 依存タスク: [sincro-rtc WebAuthn認証・セッション・ユーザー管理HTTP API](../../sincro-rtc/task-261228012007-sincro-rtc-passkey-auth-http-api/task.md)
- 後続タスク: [フロントエンド管理者コンソールとメンバー・家族記憶メンテナンスUI](../../frontend/task-261228012008-frontend-admin-console-users-and-family-memory/task.md)
