# Passkey認証CLIの未検証user_idログ出力防止・Origin検証共通化・preview監査ログを追加する

## 背景 / 目的

直近の Passkey 認証・CLI 改善実装の横断レビューで、ログ保護・設定検証の堅牢性・監査ログ可観測性に関する以下の抜け漏れを特定した（根拠: セキュリティ・機密保護方針、再現済み境界不備）。

1. `internal/auth/cli.go` の `runCreateRecovery` / `runRevokeSessions` が `ValidateUserID` 検証前に `OpenStore` や `logCLIAuthEvent` を呼んでおり、誤って秘密値等を `--user-id` に渡した場合に未検証の生引数が `target_user_id` として JSONL ログへ出力される。
2. `internal/config/auth.go` の `FirstValidAuthOrigin` が `validateAuthOrigin` の安全検証（IP リテラル拒否、`localhost` 以外の `http://` 拒否、DNS 名検証）を共有していない。
3. `POST /api/v1/auth/register/preview` が他の認証 API と異なり `event=auth_event` を記録しておらず、無効トークン試行の監査可観測性が欠けている。

## 完了条件（受け入れ条件）

- [x] `runCreateRecovery` と `runRevokeSessions` が `OpenStore`・ログ記録より前に `ValidateUserID` を検証し、不正な `--user-id` 値は `target_user_id` ログ属性へ一切出力しないこと（単体テストで確認）。
- [x] `config.FirstValidAuthOrigin` が IP リテラル・不正 DNS 名・`localhost` 以外の `http://` を拒否し、WebAuthn で有効なオリジンのみを返すこと（単体テストで確認）。
- [x] `POST /api/v1/auth/register/preview` で成功・失敗ともに `event=auth_event`（`action=invite_preview`、生トークンなし）を記録し、[ログ設計](../../../documents/design/infrastructure/logging.md) を同期すること。

## スコープ境界

- **対象**: `sincromisor-server/sincro-rtc/internal/auth/`、`internal/config/`、`documents/design/infrastructure/logging.md`
- **非対象**: フロントエンド変更（別タスク [task-261230013831-fix-passkey-auth-and-admin-review-edge-cases](../../frontend/task-261230013831-fix-passkey-auth-and-admin-review-edge-cases/task.md) で対応）

## テスト

- `sincromisor-server/sincro-rtc` で `gofmt -l`、`go vet ./internal/config/... ./internal/auth/...`、`go test -race ./internal/config/... ./internal/auth/...`
- リポジトリルートで `npm run tasks:check:structure`、`prettier --check`、`npm run tasks:fixlinks -- --check`

## ドキュメント同期の要否

要。`invite_preview` の `action` 追加を `documents/design/infrastructure/logging.md` へ同期する。

## 確認結果

- `sincromisor-server/sincro-rtc` で `gofmt -l`、`go vet ./internal/config/... ./internal/auth/...`、`go test -race ./internal/config/... ./internal/auth/...` がすべて通過した。
- リポジトリルートで `npm run tasks:check:structure`（`backend-structure: strict=3, warnings=0, failures=0`）・`prettier`・`npm run tasks:fixlinks -- --check` が通過した。
- コメント点検: PASS（`FirstValidAuthOrigin` の安全検証規則共有と `cli.go` の未検証引数非出力の理由を日本語コメントへ反映）。
