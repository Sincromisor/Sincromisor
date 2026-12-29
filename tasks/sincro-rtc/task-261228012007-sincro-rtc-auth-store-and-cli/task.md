# sincro-rtcに認証設定・SQLiteストアとCLIブートストラップを実装する

## 背景 / 目的

[Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md) および [ADR-261228 Passkey認証とユーザー・ロール管理の統合方式](../../../documents/design/decisions/ADR-261228-passkey-auth-and-role-management.md) に基づき、`sincro-rtc` 側の認証機能全体の土台となる設定検証・SQLite 永続化ストア・ホスト側 CLI ブートストラップを実装する（根拠: ユーザー要求、セキュリティ境界の確立、既定無認証ローカル構成の維持）。

HTTP API・WebAuthn 処理や RTC シグナリング認可と分離して永続化と設定境界を先に確立することで、後続タスクの実装・検証負担を抑える。

## 完了条件（受け入れ条件）

- [x] `sincro-rtc` の起動設定（[internal/config](../../../sincromisor-server/sincro-rtc/internal/config)）へ `SINCRO_AUTH_MODE`（既定 `disabled`、`disabled` / `passkey`）、`SINCRO_AUTH_RP_ID`、`SINCRO_AUTH_RP_NAME`（既定 `Sincromisor`）、`SINCRO_AUTH_ORIGINS`、`SINCRO_AUTH_DB_PATH`（既定 `/var/lib/sincromisor/auth/auth.db`）を追加し、`passkey` 時は IP リテラル・`localhost` 以外の非 HTTPS Origin・RP ID と Origin ホストの不一致を起動時に明示エラーで拒否すること。
- [x] `SINCRO_AUTH_MODE=disabled`（既定）では認証 DB 初期化や追加設定を要求せず、既存の起動・ヘルスチェック・テストに一切影響を与えないこと。
- [x] 純 Go SQLite ドライバー（`modernc.org/sqlite`）を用いた `internal/auth` ストアを実装し、`auth_users`・`auth_passkeys`・`auth_sessions`・`auth_invites` の冪等マイグレーション（WAL モード・権限 `0600`）と CRUD を備えること。セッション ID および招待トークンは SHA-256 ハッシュのみ保存し、最後のアクティブ `admin` の降格・無効化および各ユーザーの最後の有効 Passkey 削除を不変条件エラーで拒否すること。
- [x] ホスト運用用の CLI サブコマンド `sincro-rtc auth create-bootstrap`（アクティブ `admin` が 0 件のときのみ 15 分有効のワンタイムトークンを標準出力へ発行）および `sincro-rtc auth create-recovery --user-id <id>`（既存ユーザー向けの端末復旧トークンを発行）を実装し、構造化ログへ生トークンを出力しないこと。
- [x] [compose/sincro-rtc.yml](../../../compose/sincro-rtc.yml)（名前付きボリューム `sincro-auth-data` の `/var/lib/sincromisor/auth` マウントと環境変数受け渡し）、[examples/compose.env](../../../examples/compose.env)、[sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[storage.md](../../../documents/design/infrastructure/storage.md)、[compose.md](../../../documents/design/infrastructure/compose.md) を同期していること。

## 設計判断

- 外部境界（環境変数・ボリューム）の正本対応:
    - 設定サンプル: [examples/compose.env](../../../examples/compose.env)（既定 `SINCRO_AUTH_MODE=disabled`）
    - 受け渡し・ボリューム: [compose/sincro-rtc.yml](../../../compose/sincro-rtc.yml)
    - 検証・消費: `sincromisor-server/sincro-rtc/internal/config` および `internal/auth`
- `sincro-rtc` の既存静的ビルド・コンテナ構成を維持するため、CGO を要する SQLite ドライバーではなく `modernc.org/sqlite` を採用する。
- WebAuthn 検証と HTTP エンドポイントは [WebAuthn認証・セッション・ユーザー管理HTTP API](../task-261228012007-sincro-rtc-passkey-auth-http-api/task.md) へ分離し、本タスクではストア契約・ロックアウト防止不変条件・CLI 払い出しに責務を絞る。

## スコープ境界

- **対象**:
    - `sincromisor-server/sincro-rtc/go.mod` / `go.sum`、`cmd/sincro-rtc/`、`internal/config/`、`internal/auth/`（設定・SQLite ストア・トークン生成/検証・CLI サブコマンド）および単体テスト
    - `compose/sincro-rtc.yml`、`examples/compose.env`
    - `documents/design/backend/services/sincro-rtc.md`、`documents/design/infrastructure/storage.md`、`documents/design/infrastructure/compose.md`
- **非対象**:
    - `go-webauthn` 統合、HTTP ルート（`/api/v1/auth/*`・`/api/v1/admin/*`）、`Caddyfile` 変更（後続タスク）
    - RTC シグナリング認可・パイプライン伝播・フロントエンド UI（後続タスク）

## テスト

`sincromisor-server/sincro-rtc/` で次を実行する。

```sh
gofmt -l cmd internal
go vet ./...
go test ./internal/config/... ./internal/auth/... ./cmd/...
```

単体テストで以下を検証する。

- `disabled` 既定設定の受理と、`passkey` 時の必須欠落・IP リテラル・非 HTTPS Origin・RP ID 不一致の拒否。
- 一時ディレクトリ上の SQLite で 4 テーブル初期化、ユーザー/Passkey/セッション/招待の作成・消費・失効、および最後の `admin` 降格/無効化拒否・最後の Passkey 削除拒否。
- `create-bootstrap` が初回のみ成功し `admin` 登録後は拒否されること、および `create-recovery` の対象不在拒否・ハッシュ保存確認。

あわせてリポジトリルートで `npm run tasks:check:structure`、`npm run infra:test:compose`、`docker compose --env-file examples/compose.env config --quiet`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。新規環境変数・ボリューム `sincro-auth-data`・CLI ブートストラップ/復旧コマンドを [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[storage.md](../../../documents/design/infrastructure/storage.md)、[compose.md](../../../documents/design/infrastructure/compose.md) へ同期する。

## 確認結果

- `sincromisor-server/sincro-rtc/`: `gofmt -l cmd internal`（差分なし）、`go vet ./...`（PASS）、`go test -race ./internal/config/... ./internal/auth/...`（PASS）、`go test -race ./cmd/... -run 'Test(NewSynthDecoder|Run|Log)'`（PASS）、`go mod tidy -diff`（差分なし）。なおサンドボックス内では非ループバックNICがないため、`cmd/sincro-rtc` の既存実NICプロセス試験2件は環境制約で対象外。
- リポジトリルート: `npm run tasks:check:structure`（strict=14, warnings=0, failures=0）、`npm run infra:test:compose`（18/18 PASS）、`docker compose --env-file examples/compose.env -f compose.yml config --quiet`（PASS）、Prettier（変更文書整形済み）、`npm run tasks:fixlinks -- --check`（PASS）。
- コメント点検: PASS（新規・変更した Go パッケージ/公開シンボルと不変条件・所有権コメントを確認）。

## 関連

- 依存タスク: [Passkey認証とユーザー・ロール管理の統合設計](../../documentation/task-261228000424-passkey-user-auth-and-role-design/task.md)
- 後続タスク: [sincro-rtc WebAuthn認証・セッション・ユーザー管理HTTP API](../task-261228012007-sincro-rtc-passkey-auth-http-api/task.md)
