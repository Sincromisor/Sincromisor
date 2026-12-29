# sincro-rtcにWebAuthn認証・セッション・ユーザー管理HTTP APIを実装する

## 背景 / 目的

[sincro-rtc認証設定・SQLiteストアとCLIブートストラップ](../task-261228012007-sincro-rtc-auth-store-and-cli/task.md) で整備したストア上に、`github.com/go-webauthn/webauthn` による Passkey 登録・ログイン、サーバー側セッション Cookie、CSRF 防御、および管理者向けユーザー・招待管理 HTTP API を実装する（根拠: ユーザー要求およびセキュリティ境界の確立）。

## 完了条件（受け入れ条件）

- [x] `github.com/go-webauthn/webauthn` とプロセス内有界 TTL チャレンジストア（TTL 5 分・上限 1024 件・ワンタイム消費・終了時回収）を組み込み、`GET /api/v1/auth/me`、`POST /api/v1/auth/login/{options,verify}`、`POST /api/v1/auth/register/{options,verify}`、`POST /api/v1/auth/logout`、`GET/POST/DELETE /api/v1/auth/passkeys` を実装していること。
- [x] サインイン完了時に 32 バイト乱数セッション ID を `sincro_session` Cookie（`HttpOnly; SameSite=Lax; Path=/`、HTTPS Origin 時は `Secure` 必須）で発行し、状態変更 API で `Origin` 完全一致・`Sec-Fetch-Site: same-origin`・`Content-Type: application/json` 検証による CSRF 防御を行うこと。
- [x] `admin` ロール専用のユーザー管理 API（`GET/PATCH /api/v1/admin/users`、`POST/DELETE /api/v1/admin/invites`、他者 Passkey 失効・`recovery` 招待発行）を実装し、ロール変更・無効化時に対象ユーザーのセッションを一括失効すること。最後の `admin` 降格/無効化・最後の Passkey 削除は HTTP 409、権限不足は HTTP 403、未認証は HTTP 401 で拒否すること。
- [x] `SINCRO_AUTH_MODE=disabled`（既定）では `GET /api/v1/auth/me` のみ `{ "mode": "disabled", "authenticated": false }` を返し、その他の `/api/v1/auth/*` および `/api/v1/admin/*` を HTTP 404（または 403）でフェイルクローズすること。
- [x] 認証・管理操作の構造化ログ `auth_event` を記録し、Cookie・生トークン・チャレンジ・公開鍵生バイト列を一切出力しないこと。あわせて [configs/Caddyfile](../../../configs/Caddyfile) へ `/api/v1/auth/*`・`/api/v1/admin/*` の転送経路を追加し、[sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md) と [logging.md](../../../documents/design/infrastructure/logging.md) を同期していること。

## 設計判断

- 外部境界: [configs/Caddyfile](../../../configs/Caddyfile) は `/api/v1/auth/*` と `/api/v1/admin/*` を既存の `RTCSignalingServer.service.consul:8001` へ転送し、`agent-server:4111` は引き続き公開経路へ載せない。
- 状態管理と所有権: チャレンジストアのタイマー／掃除処理は `sincro-rtc` の既存シャットダウンコンテキストへ接続し、終了時にリークなく回収する。
- RTC シグナリング（`/offer`・`/candidate`）の認可と、家族記憶メンテナンスの `agent-server` プロキシは別タスクへ分離し、本タスクでは純粋な認証・ユーザー管理 HTTP 境界と認可ミドルウェアの構築に集中する。

## スコープ境界

- **対象**:
    - `sincromisor-server/sincro-rtc/go.mod` / `go.sum`、`internal/auth/`（WebAuthn サービス、チャレンジストア、セッション/CSRF ミドルウェア、HTTP ハンドラ）、`internal/signaling/` または HTTP ルーター登録、`cmd/sincro-rtc/`
    - `sincromisor-server/sincro-rtc/` の単体・HTTP テスト
    - `configs/Caddyfile`、`documents/design/backend/services/sincro-rtc.md`、`documents/design/infrastructure/logging.md`
- **非対象**:
    - `/api/v1/RTCSignalingServer/*` の認可・セッション所有者検証（別タスク）
    - `/api/v1/admin/family-memory/*` の `agent-server` 中継（別タスク）
    - フロントエンド画面実装（別タスク）

## テスト

`sincromisor-server/sincro-rtc/` で次を実行する。

```sh
gofmt -l cmd internal
go vet ./...
go test ./internal/auth/... ./internal/signaling/... ./cmd/...
```

HTTP ハンドラ単体テストで以下を検証する。

- 擬似 WebAuthn 検証またはテスト用 Authenticator 応答による初回ブートストラップ登録→ログイン→`GET /api/v1/auth/me`→ログアウト、および招待トークン消費・再使用拒否。
- `Origin` 不一致・`Sec-Fetch-Site: cross-site`・未認証・非 `admin` による 401/403 拒否、ロール変更・無効化後の既存セッション即時失効。
- `SINCRO_AUTH_MODE=disabled` 時のフェイルクローズ確認、および構造化ログ出力に Cookie・生トークンが含まれないこと。

あわせてリポジトリルートで `npm run tasks:check:structure`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。認証・ユーザー管理エンドポイント、Caddy 経路、`auth_event` ログ項目を [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md) と [logging.md](../../../documents/design/infrastructure/logging.md) へ同期する。

## 確認結果

- `sincromisor-server/sincro-rtc/`: `gofmt -l cmd internal`（差分なし）、`go vet ./...`（PASS）、`go test -race ./internal/auth/... ./internal/signaling/...`（PASS）、`go test -race ./cmd/... -run 'Test(NewSynthDecoder|Run|Log)'`（PASS）、`go mod tidy -diff`（差分なし）。
- リポジトリルート: `npm run tasks:check:structure`（strict=12, warnings=0, failures=0）、Prettier、`npm run tasks:fixlinks -- --check`（PASS）。
- コメント点検: PASS（新規 WebAuthn 検証器・有界チャレンジストア・HTTP ハンドラの所有権・生存期間・エラー契約コメントを確認）。

## 関連

- 依存タスク: [sincro-rtc認証設定・SQLiteストアとCLIブートストラップ](../task-261228012007-sincro-rtc-auth-store-and-cli/task.md)
- 後続タスク:
    - [RTCシグナリング認可とセッション所有者検証](../task-261228012008-sincro-rtc-signaling-auth-and-session-ownership/task.md)
    - [家族記憶管理プロキシとagent-serverロール認可連携](../../backend/task-261228012008-family-memory-admin-proxy-and-role-auth/task.md)
