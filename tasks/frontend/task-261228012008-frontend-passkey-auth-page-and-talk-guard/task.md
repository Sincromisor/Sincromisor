# フロントエンドにPasskey認証ページと会話画面の認証連携を実装する

## 背景 / 目的

[Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md) に基づき、利用者がブラウザーから Passkey でサインイン・初回管理者登録・招待受諾・端末復旧・自分の Passkey 管理を行える `/auth/` ページと、会話ページ（`/simple-vrm/` 等）での認証連携を実装する（根拠: ユーザー要求および既定無認証構成・OBS 利用との両立）。

## 完了条件（受け入れ条件）

- [x] `sincromisor-frontend` に `@simplewebauthn/browser` を導入し、[vite.config.js](../../../sincromisor-frontend/vite.config.js) の `pageRouteAliases` へ新規 MPA ページ `auth`（生成元 `src/pages/auth/index.html`、公開 URL `/auth/`）を追加していること。
- [x] 認証 API クライアント（`zod` による応答検証、`credentials: "same-origin"`）と `/auth/` 画面を実装し、Passkey ログイン、URL フラグメント（`#bootstrap=` / `#invite=` / `#recovery=`）によるトークン消費・登録、自分の Passkey 一覧・追加・削除、ログアウトを行えること（トークンをクエリパラメータや `localStorage` に残さず、受領後に履歴から除去すること）。
- [x] `SINCRO_AUTH_MODE=passkey` の環境で `/simple-vrm/` を開いた際、未認証または RTC API の HTTP 401 応答時に `/auth/` へ誘導でき、認証済み時は軽量ヘッダー等へ現在の表示名・ログアウト導線（`admin` ロール時のみ `/admin/` へのリンク）を表示すること。OBS 自動開始時は余計な管理導線を重ねないこと。
- [x] `SINCRO_AUTH_MODE=disabled`（既定）の環境ではトップページ（`/`）および会話ページ（`/simple-vrm/`）に認証・管理導線を表示せず、従来の起動・テスト・ビルドに回帰がないこと。
- [x] [pages.md](../../../documents/design/frontend/pages.md) へ `/auth/` ページの追加を同期していること。

## 設計判断

- Web UI 設計原則（[web-ui-ux.md](../../../documents/rules/web-ui-ux.md)）と既存 MPA 構成（[pages.md](../../../documents/design/frontend/pages.md)）に従い、認証 UI を `/auth/` に分離して会話ページの描画バンドルを肥大化させない。
- メンバー管理と家族記憶メンテナンスの `/admin/` コンソールは [フロントエンド管理者コンソール](../task-261228012008-frontend-admin-console-users-and-family-memory/task.md) へ分離し、本タスクでは一般ユーザー・初回セットアップの認証体験と会話画面連携に集中する。

## スコープ境界

- **対象**:
    - `sincromisor-frontend/package.json`（`@simplewebauthn/browser` 追加）、`vite.config.js`
    - `sincromisor-frontend/src/features/auth/`（認証 API クライアント・WebAuthn ラッパー・状態管理）
    - `sincromisor-frontend/src/pages/auth/`（`/auth/` ページ一式）
    - `sincromisor-frontend/src/pages/simpleVrm/`・共通シェル等の認証モード連動（最小限）
    - Vitest 単体テスト、`documents/design/frontend/pages.md`
- **非対象**:
    - `/admin/` ページ（メンバー管理・家族記憶メンテナンス UI）の実装（後続タスク）
    - バックエンド API の変更

## テスト

`sincromisor-frontend/` で次を実行する。

```sh
../node_modules/.bin/biome check src/features/auth src/pages/auth src/pages/simpleVrm vite.config.js
npm run typecheck
npm run test
npm run build
```

Vitest 単体テストで以下を検証する。

- 認証 API クライアントの `zod` 応答検証、フラグメントからの `#bootstrap=` / `#invite=` / `#recovery=` 抽出と履歴クリア、`disabled` / `passkey` 状態分岐。
- 未認証・401 応答時の `/auth/` 誘導判定と、`disabled` 時に認証導線が非表示になること。

あわせてリポジトリルートで `npm run tasks:check:structure`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。新規 MPA ページ `/auth/` の役割と URL を [pages.md](../../../documents/design/frontend/pages.md) へ同期する。

## 関連

- 依存タスク: [RTCシグナリング認可とセッション所有者検証](../../sincro-rtc/task-261228012008-sincro-rtc-signaling-auth-and-session-ownership/task.md)
- 後続タスク: [フロントエンド管理者コンソールとメンバー・家族記憶メンテナンスUI](../task-261228012008-frontend-admin-console-users-and-family-memory/task.md)

## 確認結果

- `sincromisor-frontend` にて `../node_modules/.bin/biome check src/features/auth src/pages/auth src/app/shell/sincroPageAppShell.tsx vite.config.js tests/main/main.spec.ts`、`npm run typecheck`、`npm run test`（201 テストファイル全件 PASS）、`npm run build`（`dist/auth/index.html` 生成確認）を実行しすべて通過した。
- リポジトリルートにて `npm run tasks:check:structure`、`npm run format:md`、`npm run tasks:fixlinks -- --check` を実行し通過した。
- コメント点検: PASS（新規・変更モジュールの公開型・境界制約・例外分離・Signal API 補助通知の理由を日本語 JSDoc / 実装コメントで記載）。
