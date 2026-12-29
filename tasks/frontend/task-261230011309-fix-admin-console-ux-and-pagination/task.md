# 管理者コンソール(/admin/)の表示名編集・リンクコピー状態・セッション失効・記憶ページ送りを改善する

## 背景 / 目的

管理者コンソール（`/admin/`）の運用レビューで、メンバー管理と家族記憶メンテナンスにおける以下の不具合と機能不足を特定した（根拠: ユーザー要求、再現済み不具合、既存 API との不整合）。

1. **メンバーの表示名編集 UI がない**: バックエンド `PATCH /api/v1/admin/users/:id` と `adminApiClient.ts`（`patchAdminUser`）は `display_name` 更新に対応しているが、`MemberUserCard` に編集フォームがなく、登録時の誤字等を管理画面から修正できない。
2. **発行リンクのコピー状態がリセットされない・復旧リンク発行位置が見落とされやすい**: `InvitePanel` の `copied` 状態が、別ユーザーの「端末復旧リンク発行」で `issuedLink` が差し替わっても `false` に戻らず、未コピーの新 URL に「コピーしました」と表示されたままになる。また下部ユーザーカードから復旧リンクを発行しても上部枠が画面外にある。
3. **管理者からの全セッション強制失効操作と最後の Passkey 注意文言が欠落している**: 端末紛失時に管理者が対象ユーザーの全セッションを明示失効する UI がなく、最後の 1 件 Passkey に対するロックアウト防止の事前説明も `/auth/` と揃っていない。
4. **家族記憶が 51 件以上になると一覧で閲覧できない**: `FamilyMemoryTab` が `limit: 50` 固定で `offset` によるページ送りがなく、51 件目以降を一覧から確認できない。またカテゴリ選択肢（`fact`, `event`, `rule`, `topic`, `preference`, `profile`）が英語のまま表示されている。

## 完了条件（受け入れ条件）

- [x] `MemberUserCard` にアカウント表示名（`auth_users.display_name`）の編集フォームを追加し、`PATCH /api/v1/admin/users/:id` で更新できること。家族キャラクター向け「呼び方・続柄」フォームと役割の違いが分かるラベルを付けること。
- [x] `MemberUserCard` に「全セッションを強制失効」（`POST /api/v1/admin/users/:id/revoke-sessions`、確認ダイアログ付き）を追加し、Passkey が 1 件のみのユーザーにはロックアウト防止のため最後の 1 件は失効できない旨の注意文言を表示すること。
- [x] `InvitePanel` で `issuedLink.url` が更新された際に `copied` 状態を確実にリセットし、下部ユーザーカードから端末復旧リンクを発行した場合も発行済みリンク枠へ視認・スクロール（または該当位置での案内・移動）しやすいように改善すること。
- [x] `FamilyMemoryTab` に `offset` を用いたページネーション（「前へ」「次へ」および現在の表示範囲・総件数表示、検索・絞り込み変更時の先頭ページ戻し）を実装し、51 件以上の記憶を一覧閲覧できること。
- [x] 家族記憶のカテゴリ選択・表示バッジ（`fact`, `event`, `rule`, `topic`, `preference`, `profile`）に分かりやすい日本語ラベルを表示すること（未知の既存自由文字列も壊さずフォールバック表示する）。

## 設計判断

- 先行タスク [task-261230011300-passkey-auth-profile-preview-and-session-revocation-api](../../sincro-rtc/task-261230011300-passkey-auth-profile-preview-and-session-revocation-api/task.md) が提供する `POST /api/v1/admin/users/:id/revoke-sessions` を `adminApiClient.ts` へ追加して呼び出す。
- `display_name` 更新と `offset` ページネーションは既存のバックエンド API と `adminApiClient.ts` 契約をそのまま利用する。

## スコープ境界

- **対象**:
    - `sincromisor-frontend/src/features/admin/`（`adminApiClient.ts`、`adminGuard.ts`、単体テスト）
    - `sincromisor-frontend/src/pages/admin/`（`invitePanel.tsx`、`memberUserCard.tsx`、`memberManagementTab.tsx`、`familyMemoryTab.tsx`、`familyMemoryForm.tsx`、`familyMemoryItemCard.tsx`）
    - `sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`
- **非対象**:
    - バックエンド API 変更（先行タスクで対応）
    - `/auth/`・トップページ・会話画面の変更

## 実装方針

- `InvitePanel` は `issuedLink?.url` の変化時に `copied` を `false` に戻し、復旧リンク発行時の通知またはスクロール先要素へ参照を持たせて視認性を確保する。
- `adminGuard.ts` にカテゴリ日本語ラベル変換関数を追加し、`FamilyMemoryForm`・`FamilyMemoryItemCard` で共通利用する。

## テスト

- `sincromisor-frontend` で `npx biome check`、`npm run typecheck`、`npm run test`、`npm run build` を実行する。
- `npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts` に表示名編集・リンクコピー状態リセット・セッション失効・家族記憶ページ送りの確認を追加して実行する。
- リポジトリルートで `npm run tasks:check:structure`、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

不要。`/admin/` ページの責務と公開 URL は既存設計の範囲内であり、利用者向けガイドは後続タスク [task-261230011316-passkey-auth-deployment-and-user-guide](../../documentation/task-261230011316-passkey-auth-deployment-and-user-guide/task.md) で反映する。

## 確認結果

- `sincromisor-frontend` で `npx biome check`、`npm run typecheck`、`npm run test`（202 テストファイル全件 PASS）、`npm run build` がすべて通過した。
- 実 `sincro-rtc` + CDP 仮想認証器での Playwright E2E（`npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`）で、アカウント表示名編集・55 件記憶のページ送り・タブ復帰時の新規メンバー再取得・管理者による全セッション強制失効を含め全経路 PASS（1 passed, 4.8s）。
- リポジトリルートで `npm run tasks:check:structure`（`frontend-structure: strict=12, warnings=0, failures=0`）・`npm run tasks:fixlinks -- --check` が通過した。
- コメント点検: PASS（`MemberAccountForm` の責務分離、`InvitePanel` のコピー状態リセットとスクロール誘導、`FamilyMemoryPagination`・`formatFamilyMemoryCategoryLabel` の契約を日本語コメントへ反映）。
