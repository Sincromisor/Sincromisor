# フロントエンドに管理者コンソールとメンバー・家族記憶メンテナンスUIを実装する

## 背景 / 目的

[家族記憶管理プロキシとagent-serverロール認可連携](../../backend/task-261228012008-family-memory-admin-proxy-and-role-auth/task.md) と [フロントエンドPasskey認証ページ](../task-261228012008-frontend-passkey-auth-page-and-talk-guard/task.md) の上に、管理者がブラウザーから家族メンバー・招待・Passkey と家族キャラクターの長期記憶をメンテナンスできる独立管理ページ `/admin/` を実装する（根拠: ユーザー要求および小型モデル誤記憶の運用保守性）。

## 完了条件（受け入れ条件）

- [x] [vite.config.js](../../../sincromisor-frontend/vite.config.js) の `pageRouteAliases` へ新規 MPA ページ `admin`（生成元 `src/pages/admin/index.html`、公開 URL `/admin/`）を追加し、`GET /api/v1/auth/me` で未認証時は `/auth/` へ誘導、非 `admin` や 403 応答時はアクセス不可表示とするガードを実装していること。
- [x] **メンバー管理タブ**: `/api/v1/admin/users`・`/api/v1/admin/invites` および `/api/v1/admin/family-memory/members` を用いて、ユーザー一覧・ロール変更・無効化・家族招待リンク発行（コピー可能）・端末復旧リンク発行・Passkey 失効、および家族キャラクター向けの呼び方・続柄編集を行えること。
- [x] **家族記憶メンテナンスタブ**: `/api/v1/admin/family-memory/items` を用いて、種別（共有記憶・メンバー記憶・エピソード・自己成長メモ）・メンバー・FTS5 検索語による一覧参照と、記憶項目の新規作成・編集・削除（確認ダイアログ付き）を行えること。
- [x] Vitest 単体テストに加え、Playwright（CDP 仮想認証器）で「初回 Passkey 登録 → ログイン → `/admin/` でのメンバー招待・記憶の作成/検索/編集/削除 → 非 `admin` の 403 拒否」の主要 E2E 経路を確認していること。
- [x] [pages.md](../../../documents/design/frontend/pages.md) へ `/admin/` ページの追加を同期していること。

## 設計判断

- Web UI 設計原則（[web-ui-ux.md](../../../documents/rules/web-ui-ux.md)）に従い、誤操作防止（削除・無効化・Passkey 失効の確認、最後の `admin` 変更失敗など 409 エラーの明快な日本語案内）と、`SINCRO_AUTH_MODE=disabled` 時に機能無効を明示する表示を備える。
- 認証 API クライアントは [フロントエンドPasskey認証ページ](../task-261228012008-frontend-passkey-auth-page-and-talk-guard/task.md) の `src/features/auth/` を再利用し、管理者固有の API クライアント・状態は `src/features/admin/`・`src/pages/admin/` へ分離する。

## スコープ境界

- **対象**:
    - `sincromisor-frontend/vite.config.js`
    - `sincromisor-frontend/src/features/admin/`、`src/pages/admin/`
    - Vitest 単体テスト、Playwright 仮想認証器 E2E テスト
    - `documents/design/frontend/pages.md`
- **非対象**:
    - Mastra Studio Editor（第 1 層: 人格の核）の画面統合
    - バックエンド API 契約の変更

## テスト

`sincromisor-frontend/` で次を実行する。

```sh
../node_modules/.bin/biome check src/features/admin src/pages/admin vite.config.js
npm run typecheck
npm run test
npm run build
```

あわせて Playwright テスト（仮想認証器による主要 E2E 経路）、およびリポジトリルートで `npm run tasks:check:structure`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。新規 MPA ページ `/admin/` の役割と URL を [pages.md](../../../documents/design/frontend/pages.md) へ同期する。

## 関連

- 依存タスク:
    - [家族記憶管理プロキシとagent-serverロール認可連携](../../backend/task-261228012008-family-memory-admin-proxy-and-role-auth/task.md)
    - [フロントエンドPasskey認証ページと会話画面連携](../task-261228012008-frontend-passkey-auth-page-and-talk-guard/task.md)
- 関連設計: [Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md)

## 確認結果

- `sincromisor-frontend` にて `../node_modules/.bin/biome check src/features/admin src/pages/admin tests/auth vite.config.js`、`npm run typecheck`、`npm run test`（202 テストファイル全件 PASS）、`npm run build`（`dist/admin/index.html` 生成確認）を実行し通過した（`noExcessiveCognitiveComplexity` 助言警告はタスク方針に従い記録のみ）。
- Playwright（`npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`、Google Chrome + CDP CTAP2 仮想認証器 + 実ビルド済み `sincro-rtc` バイナリ + 家族記憶管理プロキシスタブ）で「初回ブートストラップ Passkey 登録 → ログアウト/再ログイン → `/admin/` での招待発行・呼び方/続柄保存・記憶作成/FTS5 検索/編集/確認付き削除 → 非 `admin` 招待登録後の `/admin/` および管理 API 403 拒否」の全経路が PASS した（1 passed, 4.1s）。
- リポジトリルートにて `npm run tasks:check:structure`（`frontend-structure: failures=0`, `backend-structure: failures=0`）、`npm run format:md`、`npm run tasks:fixlinks -- --check` を実行し通過した。
- コメント点検: PASS（公開型・API クライアント・ガード・タブ UI・E2E テストスタブの境界条件と設計意図を日本語 JSDoc / 実装コメントで記載）。
