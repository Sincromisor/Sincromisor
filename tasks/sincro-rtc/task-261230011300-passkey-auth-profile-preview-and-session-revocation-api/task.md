# Passkey認証APIに表示名変更・招待種別確認・Passkey失効時セッション遮断を追加する

## 背景 / 目的

Passkey認証のユーザー体験・安全性レビューで、フロントエンド UI の改善や端末紛失対応の前提となるバックエンド HTTP API の不足を特定した（根拠: ユーザー要求、既存設計契約との不整合、安全性）。

1. **一般ユーザーの表示名変更 API がない**: [Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md) の権限マトリクスで全ロールに「自分の表示名管理: 可」と定めているが、`/api/v1/auth/me` は `GET` のみで本人が表示名を変更できない。
2. **招待・復旧トークンの事前確認 API がない**: 手動トークン貼り付け時にフロントエンドが招待（`invite`）と端末復旧（`recovery`）を判別できず、復旧トークンでも表示名入力を強制してしまう。また管理者が設定した `display_name_hint` や招待先ロールを登録前に提示できない。
3. **Passkey 失効後も紛失端末の既存セッションが最大 30 日生存する**: `Store.DeletePasskey` が `auth_passkeys` を削除するだけで `auth_sessions` を失効させず、全端末ログアウトや管理者のセッション強制失効エンドポイントもないため、紛失端末を即座に遮断できない。

## 完了条件（受け入れ条件）

- [x] `PATCH /api/v1/auth/me` を追加し、CSRF 検証と認証済みセッションのうえ本人の `display_name` を検証・更新して最新ユーザー情報を返し、`event=auth_event` を記録すること。
- [x] `POST /api/v1/auth/register/preview` を追加し、CSRF 検証のうえ指定された生トークンを消費せず（`Store.PeekInvite` を利用）有効性を検証し、`kind`・`role`・`display_name_hint`（復旧時は対象ユーザーの現行表示名）を返すこと。無効・期限切れ・消費済みトークンは HTTP 400 で拒否すること。
- [x] Passkey 失効時に既存セッションを遮断すること。
    - 管理者による他者 Passkey 失効（`DELETE /api/v1/admin/users/:id/passkeys/:credId`）時は、対象ユーザーの全アクティブセッションを同一トランザクションで失効する。
    - 本人による Passkey 削除（`DELETE /api/v1/auth/passkeys/:credId`）時は、操作中の現在セッションを除く対象ユーザーの他アクティブセッションを一括失効する。
- [x] `POST /api/v1/auth/logout-all`（認証済み本人の全アクティブセッション失効＋現在 Cookie 削除）と `POST /api/v1/admin/users/:id/revoke-sessions`（管理者による対象ユーザー全アクティブセッション失効）を追加し、いずれも CSRF 検証と `event=auth_event` 記録を行うこと。
- [x] `SINCRO_AUTH_MODE=disabled` 時は上記新規エンドポイントもすべて HTTP 404 でフェイルクローズすること。
- [x] [Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md) および [sincro-rtc 設計](../../../documents/design/backend/services/sincro-rtc.md) のエンドポイント一覧・セッション失効契約・ログイン検証失敗時の 401 統一契約を同期すること。

## 設計判断

- `POST /api/v1/auth/register/preview` は GET クエリにトークンを載せず POST JSON 本文で受け取り、アクセスログへの生トークン露出を防ぐ。
- ログイン検証失敗時の HTTP 401 統一（アカウント・資格情報の存在列挙防止）は維持し、未登録鍵向けの 404 分岐は導入しない。

## スコープ境界

- **対象**:
    - `sincromisor-server/sincro-rtc/internal/auth/`（HTTP ハンドラ・ストア・対応テスト）
    - `documents/design/architecture/passkey-auth-and-roles.md`、`documents/design/backend/services/sincro-rtc.md`
- **非対象**:
    - フロントエンドの `/auth/`・`/admin/` UI 変更（後続タスク [task-261230011309-fix-auth-page-ux-and-profile-management](../../frontend/task-261230011309-fix-auth-page-ux-and-profile-management/task.md) および [task-261230011309-fix-admin-console-ux-and-pagination](../../frontend/task-261230011309-fix-admin-console-ux-and-pagination/task.md) で対応）
    - CLI サブコマンドや起動失敗ログ改修（別タスク [task-261230011259-passkey-auth-cli-ops-and-startup-diagnostics](../task-261230011259-passkey-auth-cli-ops-and-startup-diagnostics/task.md) で対応）

## 実装方針

- `internal/auth/store_passkeys.go` と `store_sessions.go` に、除外セッションハッシュ対応の一括失効および Passkey 削除との原子トランザクション処理を追加する。
- `internal/auth/http_auth.go`・`http_register.go`・`http_passkeys.go`・`http_admin.go`・`http_middleware.go` に新規エンドポイントとルーティングを追加する。

## テスト

- `sincromisor-server/sincro-rtc` で `go test ./internal/auth/... ./internal/signaling/...` と `go vet ./...` を実行する。
- `PATCH /api/v1/auth/me`、`POST /api/v1/auth/register/preview`（bootstrap / invite / recovery / 無効トークン）、Passkey 削除時のセッション維持・失効境界、`logout-all`、管理者 `revoke-sessions`、`disabled` 時の 404 を HTTP 単体テストとストアテストで検証する。
- リポジトリルートで `npm run tasks:check:structure`、`node_modules/.bin/prettier --check`、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。公開認証・管理 HTTP API エンドポイントとセッション失効仕様を追加するため、`documents/design/architecture/passkey-auth-and-roles.md` と `documents/design/backend/services/sincro-rtc.md` を同期する。

## 確認結果

- `sincromisor-server/sincro-rtc` で `gofmt -l`・`go vet ./internal/auth/... ./internal/signaling/...`・`go test -race ./internal/auth/... ./internal/signaling/...` がすべて通過した。
- リポジトリルートで `npm run tasks:check:structure`（`backend-structure: strict=6, warnings=0, failures=0`）・`prettier`・`npm run tasks:fixlinks -- --check` が通過した。
- コメント点検: PASS（`DeletePasskeyAndRevokeSessions`、`handleRegisterPreview` の非消費契約、セッション遮断のトランザクション境界を日本語コメントへ反映）。
