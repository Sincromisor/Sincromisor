# Passkey認証・管理者UIのエラー解析・401再認証・既存Playwrightモックと設計文書を整合させる

## 背景 / 目的

Passkey 認証と管理者コンソールの一連の実装完了後の監査で、以下の不具合・境界抜け・既存モックおよび設計文書の未同期を検出したため、まとめて修正・整合する（根拠: 再現済み契約不整合、セキュリティ境界防御、既存 Playwright 回帰防止、設計文書正本維持）。

1. `sincro-rtc` の認証・管理 API はエラー本文を `{"detail": "..."}` で返すが、フロントエンドの `apiErrorBodySchema` が `error` / `message` のみを受理しており、最後の Passkey 削除や最後の管理者変更時の HTTP 409・招待期限切れの HTTP 400 の個別日本語案内へ到達できなかった。
2. `resolveSafeNextPath` が ASCII 制御文字（`\t` / `\n` 等）を拒否しておらず、WHATWG URL 解析で `"/\t/evil.example"` がプロトコル相対 URL へ正規化され得る余地があった。
3. `/admin/` および `/auth/`（Passkey 管理画面）の操作中にセッション失効（HTTP 401）が発生した場合、サインイン画面へ自動復帰せずエラー表示に留まっていた。
4. 既存の Playwright UI テスト 5 本の `config.json` モックに必須フィールド `authMode` が未設定だった。
5. Passkey 認証関連の ADR・統合設計・索引・`storage.md`・契約参照が実装前の記述（`提案`・`目標設計`・`service-auth` のマウント先不足）のまま残っていた。

## 完了条件（受け入れ条件）

- [x] `sincromisor-frontend/src/features/auth/authSchemas.ts` および `authApiClient.ts` で `{"detail": "..."}` と `{"error": "..."}` / `{"message": "..."}` の双方を解析し、HTTP 409（最後の Passkey / 最後の管理者）や HTTP 400（招待無効）の個別日本語案内が正しく表示されること（単体テストおよび E2E で確認）。
- [x] `resolveSafeNextPath` が ASCII 制御文字を含む `next` 値を拒否し、単体テストで検証していること。
- [x] `/admin/` および `/auth/` の認証済み画面で API が HTTP 401 を返した場合にサインインフロー（`/auth/?next=...` またはサインイン表示）へ復帰すること。
- [x] `sincromisor-frontend/tests/ui/` 配下の既存 Playwright `config.json` モック（5 ファイル・6 箇所）へ `authMode: "disabled"` を同期していること。
- [x] Passkey 認証関連の ADR・設計文書・索引・`storage.md`・契約参照を現行の実装済み状態へ同期していること。

## スコープ境界

- **対象**:
    - `sincromisor-frontend/src/features/auth/`、`src/pages/auth/`、`src/pages/admin/`
    - `sincromisor-frontend/tests/auth/`、`tests/ui/`
    - `documents/design/` 配下の Passkey 認証関連 ADR・設計文書・索引・保存領域文書
- **非対象**:
    - バックエンド HTTP API 契約や DB スキーマの変更

## テスト

- `sincromisor-frontend` で `biome check`、`npm run typecheck`、`npm run test`、`npm run build`
- `npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`
- リポジトリルートで `npm run tasks:check:structure`、`npm run format:md`、`npm run tasks:fixlinks -- --check`

## 関連

- 依存タスク: [フロントエンド管理者コンソールとメンバー・家族記憶メンテナンスUI](../task-261228012008-frontend-admin-console-users-and-family-memory/task.md)

## 確認結果

- `sincromisor-frontend` で `biome check`、`npm run typecheck`、`npm run test`（202 テストファイル全件 PASS）、`npm run build` を実行し通過した。
- Playwright（`npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`）で最後の Passkey 削除時の実 409 `detail` 応答からの日本語案内を含め全経路 PASS（1 passed, 7.3s）。
- リポジトリルートで `npm run tasks:check:structure`、`npm run format:md`、`npm run tasks:fixlinks -- --check` を実行し通過した。
- コメント点検: PASS（`apiErrorBodySchema`、`resolveSafeNextPath`、`handleAdminAuthFailure` の契約と境界条件を日本語コメントへ反映）。
