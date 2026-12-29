# 認証ページ(/auth/)のサインイン後遷移・招待フロー・表示名変更と全端末ログアウトUXを改善する

## 背景 / 目的

Passkey認証ページ（`/auth/`）の一般ユーザー視点レビューで、日常サインイン・家族招待・端末復旧・アカウント管理の UX 不具合と欠落を特定した（根拠: ユーザー要求、再現済み不具合、既存設計契約との不整合）。

1. **サインイン後に元の画面（`?next=`）へ戻らず、ボタン文言も破綻する**: `/simple-vrm/` や `/admin/` から未認証誘導された後にサインインしても Passkey 管理画面に留まり、`PasskeyListSection` のボタン文言が「会話画面へ進む」固定のため、`/admin/` 戻り時に同じ遷移先のボタンが重複する。
2. **サインイン済みブラウザーで招待／復旧リンクを開くと無言でトークンが消える**: `consumeAuthFragmentFromLocation` が URL からフラグメントを消去する一方、`authenticated === true` だと管理画面しか出ず、別アカウント登録や復旧へ進む案内がない。
3. **手動トークン貼り付け時に復旧トークンでも表示名が必須になる・候補値が活かされない**: URL フラグメント以外の入力では `kind` を `invite` 固定にしており、復旧トークンでも表示名入力を強制し、招待時の `display_name_hint` や招待ロールも事前表示されない。
4. **通常サインイン画面で招待フォームが常時フル展開されている**: 既存ユーザーの日常ログイン画面に招待トークン・表示名欄が並び誤入力を誘発する。
5. **自分の表示名変更・全端末ログアウトが画面にない**: 設計上許可されている自分の表示名更新や、端末紛失時の全端末ログアウト導線が未実装である。また `passkeyCeremony.ts` にサーバーが返さない HTTP 404 前提の未到達 Signal API 分岐が残っている。

## 完了条件（受け入れ条件）

- [x] 明示的な `?next=` クエリを伴って `/auth/` へ遷移してきた場合、Passkey サインインまたは登録の完了後に検証済みの `nextPath` へ自動遷移すること。`PasskeyListSection` に表示する戻りボタンの文言も `nextPath`（`/admin/` 等）に応じて切り替わり、`/admin/` への重複リンクが生じないこと。
- [x] サインイン済み状態で `#bootstrap=` / `#invite=` / `#recovery=` フラグメント付き URL を開いた場合、トークンを受け取った旨と「ログアウトして登録・復旧へ進む」操作を案内するバナーを表示すること。
- [x] 招待・復旧トークン（リンク経由・手動貼り付け双方）で `POST /api/v1/auth/register/preview` を呼び、種別（初回管理者 / 家族招待 / 端末復旧）・ロール・`display_name_hint` を画面へ反映すること。復旧トークン時は手動貼り付けでも表示名入力を不要とし、招待時は候補表示名を初期値へ設定すること。
- [x] 初期化済み（`initialized === true`）かつフラグメント未指定の通常サインイン画面では、招待・復旧トークン登録フォームを既定で折りたたみ（`<details>` 等）、リンク経由または未初期化時のみ前面展開すること。
- [x] `PasskeyListSection` に自分の表示名変更フォーム（`PATCH /api/v1/auth/me`）と「すべての端末からログアウト」操作（`POST /api/v1/auth/logout-all`、確認ダイアログ付き）を追加し、Passkey 削除確認ダイアログにも他端末セッション失効の旨を反映すること。
- [x] `passkeyCeremony.ts` の到達しない `error.status === 404` によるログイン時 Signal API 分岐を削除し、サーバーの 401 統一契約と整合させること。

## 設計判断

- 先行タスク [task-261230011300-passkey-auth-profile-preview-and-session-revocation-api](../../sincro-rtc/task-261230011300-passkey-auth-profile-preview-and-session-revocation-api/task.md) が提供する `PATCH /api/v1/auth/me`、`POST /api/v1/auth/register/preview`、`POST /api/v1/auth/logout-all` を消費する。
- `?next=` による自動遷移は URL クエリに明示指定がある場合のみ行い、ユーザーが Passkey 管理目的で `/auth/` を直接開いた場合は自動遷移せず管理画面を表示する。

## スコープ境界

- **対象**:
    - `sincromisor-frontend/src/features/auth/`（`authApiClient.ts`、`authSchemas.ts`、`authFragment.ts`、`passkeyCeremony.ts`、単体テスト）
    - `sincromisor-frontend/src/pages/auth/`（`authPageApp.tsx`、`inviteRegisterSection.tsx`、`passkeyListSection.tsx`）
    - `sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`
- **非対象**:
    - トップページ・会話画面・`AuthHeaderBar` の改修（別タスク [task-261230011301-fix-talk-home-auth-navigation-and-responsive](../task-261230011301-fix-talk-home-auth-navigation-and-responsive/task.md) で対応）
    - `/admin/` ページの改修（別タスク [task-261230011309-fix-admin-console-ux-and-pagination](../task-261230011309-fix-admin-console-ux-and-pagination/task.md) で対応）

## 実装方針

- `authFragment.ts` に明示 `next` の有無を判定できるヘルパーを追加し、`authPageApp.tsx` でサインイン・登録完了時の自動遷移とサインイン済みフラグメント受領バナーを制御する。
- `inviteRegisterSection.tsx` はフラグメント受領時に自動でプレビュー取得し、手動入力時は入力確認ボタン（または確定時プレビュー）で `kind`・`role`・`display_name_hint` を反映する。
- 既存の `ConfirmActionDialog` と `portalSurface.css` のスタイルを再利用する。

## テスト

- `sincromisor-frontend` で `npx biome check`、`npm run typecheck`、`npm run test`、`npm run build` を実行する。
- `npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts` に、サインイン後の `?next=` 遷移・招待プレビュー／表示名変更・全端末ログアウトの確認を追加して実行する。
- リポジトリルートで `npm run tasks:check:structure`、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

不要。`/auth/` ページの責務と公開 URL は既存設計 [フロントエンドのページ構成](../../../documents/design/frontend/pages.md) の範囲内であり、利用者ガイド更新は後続タスク [task-261230011316-passkey-auth-deployment-and-user-guide](../../documentation/task-261230011316-passkey-auth-deployment-and-user-guide/task.md) でまとめて反映する。

## 確認結果

- `sincromisor-frontend` で `npx biome check`、`npm run typecheck`、`npm run test`（202 テストファイル全件 PASS）、`npm run build` がすべて通過した。
- 実 `sincro-rtc` + CDP 仮想認証器での Playwright E2E（`npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`）で、表示名変更・`?next=/admin/` 自動遷移・招待候補プリフィル・全端末ログアウトを含め全経路 PASS（1 passed, 6.0s）。
- リポジトリルートで `npm run tasks:check:structure`（`frontend-structure: strict=8, warnings=0, failures=0`）・`npm run tasks:fixlinks -- --check` が通過した。
- コメント点検: PASS（`AccountSummarySection` の重複リンク抑止、`InviteRegisterSection` の非消費プレビューと折りたたみ理由、`runPasskeyLogin` の 401 統一契約を日本語コメントへ反映）。
