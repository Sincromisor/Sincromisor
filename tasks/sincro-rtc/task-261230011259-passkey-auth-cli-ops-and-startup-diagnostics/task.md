# Passkey認証のCLI運用コマンド拡充・起動エラー診断改善・期限切れセッション清掃を実装する

## 背景 / 目的

Passkey認証の運用レビューで、デプロイ担当・管理者が導入・障害調査・端末紛失復旧で詰まる以下の不具合と抜け漏れを特定した（根拠: ユーザー要求、再現済み不具合、安全性・運用上の制約）。

1. **単独管理者の端末紛失時に復旧対象 `user_id` を調べる手段がない**: `sincro-rtc auth create-recovery --user-id <user_id>` は不変の ULID を要求するが、ユーザー一覧を表示する CLI サブコマンドがなく、`Docker/sincro-rtc/Dockerfile` にも `sqlite3` が入っていないため管理者が自分の `user_id` を取得できない。また紛失端末の既存セッションを CLI から失効させる手段もない。
2. **起動・CLI 失敗時の原因特定が困難**: `sincromisor-server/sincro-rtc/cmd/sincro-rtc/main.go` がエラー本文を一切出さず `flag` 名と `error_type` のみ出力するため、`SINCRO_AUTH_ORIGINS` の形式違反や `create-bootstrap` の既初期化エラーの原因を管理者が判別できない。
3. **ブートストラップ・復旧 CLI の出力に完全 URL がない**: `create-bootstrap` / `create-recovery` が `path=/auth/#...` のみを出力し、`SINCRO_AUTH_ORIGINS` を設定していても完全 URL をそのままコピーできない。
4. **期限切れセッションの清掃が未接続**: `Store.DeleteExpiredSessions` が実装済みだが稼働中サーバーから呼ばれず、`auth_sessions` に期限切れレコードが蓄積する。
5. **設計文書との小差分**: [Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md) にセッション TTL の環境変数調整や `X-Forwarded-Proto` 信頼プロキシ限定の記述が残っているが、実装（定数固定・`Secure` 側フォールバック）と食い違っている。

## 完了条件（受け入れ条件）

- [x] `sincro-rtc auth list-users` サブコマンドを追加し、登録ユーザーの `user_id`・`display_name`・`role`・有効/無効状態・Passkey 件数を一覧出力できること（秘密情報やセッション・トークンは出力しない）。
- [x] `sincro-rtc auth revoke-sessions --user-id <user_id>` サブコマンドを追加し、対象ユーザーの有効セッションを一括失効して件数または結果を出力し、`event=auth_event`（`action=session_revoke` 等）を記録できること。
- [x] `sincro-rtc auth create-bootstrap` と `create-recovery` で、`SINCRO_AUTH_ORIGINS` が設定されている場合に先頭オリジンと結合した `url=<origin><path>` 行を標準出力へ併記すること（既存の `token=`・`path=`・`expires_at=` 行を維持する）。
- [x] `cmd/sincro-rtc/main.go` で起動失敗・CLI 失敗時に、機密値・生トークン・環境固有の URL やパス値を露出せずに、管理者が原因を判別できる安全な固定理由（設定検証エラーの分類コードまたは安全な CLI エラー理由）を構造化ログ／エラー出力へ残すこと。
- [x] `SINCRO_AUTH_MODE=passkey` 稼働中に `Store.DeleteExpiredSessions` を定期実行するバックグラウンド清掃ループを接続し、プロセス終了コンテキストで安全に停止すること。
- [x] [sincro-rtc 設計](../../../documents/design/backend/services/sincro-rtc.md)、[Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md)、[ログ設計](../../../documents/design/infrastructure/logging.md) を、追加 CLI サブコマンド・セッション定期清掃・セッション TTL 定数および `X-Forwarded-Proto` の現行仕様へ同期すること。

## 設計判断

- セッション有効期限（絶対 30 日・アイドル 7 日）は既定定数のまま維持し、環境変数は増やさず設計書を現行実装へ揃える。
- `main.go` のエラー出力では、環境変数や引数の生値（URL・トークン・ファイルパス等）を含まない型付き理由コードまたは固定メッセージのみ出力し、既存の機密保護方針を維持する。

## スコープ境界

- **対象**:
    - `sincromisor-server/sincro-rtc/cmd/sincro-rtc/`（`main.go`・`startup.go` 等）
    - `sincromisor-server/sincro-rtc/internal/auth/`（`cli.go`・`store_sessions.go`・対応テスト）
    - `sincromisor-server/sincro-rtc/internal/config/`（安全なエラー分類が必要な場合）
    - 関連設計文書（`sincro-rtc.md`、`passkey-auth-and-roles.md`、`logging.md`）
- **非対象**:
    - HTTP 認証・管理 API の追加・変更（別タスク [task-261230011300-passkey-auth-profile-preview-and-session-revocation-api](../task-261230011300-passkey-auth-profile-preview-and-session-revocation-api/task.md) で対応）
    - フロントエンド UI および利用者ガイド・`README.md` の更新

## 実装方針

- `internal/auth/cli.go` に `list-users`・`revoke-sessions` を追加し、`create-bootstrap` / `create-recovery` では `SINCRO_AUTH_ORIGINS` の先頭有効オリジンを読み取って `url=` を併記する。
- `internal/config/auth.go` の検証失敗に安全な理由キーを付与し、`cmd/sincro-rtc/main.go` が `reason` / `detail_code` として出力できるようにする（既存の `flag`・`error_type` 構造化ログとの後方互換を保つ）。
- `startup.go` の `processCtx` を親にして定期セッション清掃ゴルーチンを起動し、`shutdown` 時に `WaitGroup` で確実に回収する。

## テスト

- `sincromisor-server/sincro-rtc` で `go test ./internal/config/... ./internal/auth/... ./cmd/sincro-rtc/...` と `go vet ./...` を実行する。
- `list-users`・`revoke-sessions`・`url=` 出力・安全な起動失敗理由・期限切れセッション清掃の停止を単体／プロセステストで検証する。
- リポジトリルートで `npm run tasks:check:structure`、`node_modules/.bin/prettier --check`、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。CLI サブコマンド、起動失敗ログ項目、セッション清掃および既存仕様との差分を `documents/design/backend/services/sincro-rtc.md`、`documents/design/architecture/passkey-auth-and-roles.md`、`documents/design/infrastructure/logging.md` に同期する。

## 確認結果

- `sincromisor-server/sincro-rtc` で `gofmt -l`・`go vet ./internal/config/... ./internal/auth/... ./cmd/sincro-rtc/...`・`go test -race ./internal/config/... ./internal/auth/...`・`go test -race ./cmd/sincro-rtc -run 'TestRun|TestStartup|TestNewSynth|TestJSONLog|TestProcessLifecycle|TestRegistrationLogs|TestLogging'` がすべて通過した（実 NIC 必須の結合テスト 2 件は隔離環境の制約で対象外）。
- リポジトリルートで `npm run tasks:check:structure`（`backend-structure: strict=6, warnings=0, failures=0`）・`prettier`・`npm run tasks:fixlinks -- --check` が通過した。
- コメント点検: PASS（`ValidationError`、`FirstValidAuthOrigin`、`CLIError`、`SessionSweeper`、`startupFailureLogAttrs` および終了順序の契約を日本語コメントへ反映）。
