# トップページ・会話画面の認証導線、狭幅レイアウトおよびOBS・非管理者向け案内を改善する

## 背景 / 目的

Passkey認証有効時の一般ユーザー導線をレビューした結果、トップページ・会話画面・スマートフォン表示・OBS 環境で以下の UX 問題を確認した（根拠: ユーザー要求、再現済み不具合、Web UI・UX 原則）。

1. **スマートフォン狭幅で会話画面ヘッダーが崩れる**: `sincroHeaderBox.css` の `div#sincroHeaderBox` が折り返さず `div#sincroHeaderBox__toolChrome` が `flex: 0 0 auto` のため、360〜390px 幅で `AuthHeaderBar` と右上メニューが画面幅をはみ出すかブランドロゴ側を押し潰す。ボタン高さ（`30px`）もタッチ操作には小さい。
2. **トップページ（`/`）に認証・管理導線がない**: `SINCRO_AUTH_MODE=passkey` でもトップページから `/auth/` や `/admin/` へ直接移動できず、URL 手打ちまたは会話画面経由が必要になっている。
3. **非 `admin` ユーザーに音声診断（`echo` / `playback`）の権限不足が事前に伝わらない**: トップページの「音声診断」が全ユーザーにそのまま表示され、設定画面でマイク許可して開始した瞬間に汎用の HTTP 403 メッセージで拒否される。
4. **未認証で会話画面を開いた際に設定ダイアログが一瞬ちらつく**: `SincroPageAppShell` と `ConfigurationDialog` が即座に描画された後、非同期 `fetchAuthMe` 完了で `/auth/` へ遷移するためフラッシュが発生する。
5. **OBS Studio ブラウザーソース未認証時の案内がない**: `talkAuthGuard.ts` は `obs_unauthenticated` を返すが、`AuthHeaderBar` が無表示のまま終了するため、OBS 環境で Passkey 認証が有効なときの状況と対処が分からない。

## 完了条件（受け入れ条件）

- [x] `sincroHeaderBox.css` の狭幅レスポンシブ調整により、スマートフォン幅（360〜390px 目安）の会話画面で `AuthHeaderBar`・`RightToolMenu`・タイトル部が横はみ出しや過度な圧迫を起こさず、認証バーの操作ボタンがタッチしやすい高さを確保すること。
- [x] トップページ（`src/pages/main/`）で `GET /api/v1/auth/me` を軽量参照し、`mode === "disabled"` 時は見た目・DOM 挙動を従来どおり無変更に保ち、`mode === "passkey"` 時のみヘッダー等へ認証状態に応じたリンク（未認証: サインイン、認証済み: Passkey 管理、`admin`: 管理者コンソール）を表示すること。
- [x] `mode === "passkey"` かつ非 `admin`（未認証または `member` / `guest`）の場合、トップページの「音声診断」節に管理者専用である旨を示す（または一般利用者向け誤クリックを防ぐ表示にする）こと。あわせて `rtcTalkModeMessages.ts` で `echo` / `playback` の 403 失敗時に管理者権限が必要である旨を具体的に案内すること。
- [x] 会話画面（`SincroPageAppShell` / `AuthHeaderBar`）で未認証リダイレクト確定前の設定ダイアログちらつきを抑制すること（`disabled` モードや Vite 単体開発の通常表示を遅らせたり壊したりしないこと）。
- [x] OBS ブラウザーソース環境で `obs_unauthenticated` 判定となった場合、画面操作を妨げない軽量な案内メッセージ（Passkey 認証が有効であり認証済みセッションまたは `disabled` 構成が必要である旨）を表示し、単体テストで検証すること。

## 設計判断

- トップページでは React 共通枠組みや RTC を起動しない既存方針（[フロントエンドのページ構成](../../../documents/design/frontend/pages.md#正式トップページ)）を維持し、既存の軽量スクリプト（`src/pages/main/` 配下）の延長で `GET /api/v1/auth/me` の結果だけを反映する。
- `SINCRO_AUTH_MODE=disabled` および `/api/v1/auth/me` 未提供環境（Vite 単体起動等）では、トップページ・会話画面ともに従来どおり無認証で即表示する。

## スコープ境界

- **対象**:
    - `sincromisor-frontend/src/styles/sincroHeaderBox.css`
    - `sincromisor-frontend/src/pages/main/`（`index.html`・軽量スクリプト・`styles.css`）
    - `sincromisor-frontend/src/features/auth/`（`talkAuthGuard.ts`、`react/authHeaderBar.tsx`、関連テスト）
    - `sincromisor-frontend/src/app/shell/sincroPageAppShell.tsx`（未認証フラッシュ抑制に必要な最小範囲）
    - `sincromisor-frontend/src/features/rtc/rtcTalkModeMessages.ts`（および関連テスト）
- **非対象**:
    - `/auth/`・`/admin/` ページの UI 変更（別タスクで対応）
    - バックエンド API 変更

## 実装方針

- `sincroHeaderBox.css` は `@media (max-width: 720px)` でヘッダー行の折り返しや `sincroAuthHeaderBar` のコンパクト化（役割バッジ省略や 2 段配置等）を行い、`ResizeObserver` による `--sincro-chrome-bottom` 追従が正常に働くことを確認する。
- 既存の `talkAuthGuard.test.ts`・`rtcAuthFailure.test.ts` に、OBS 未認証表示と `echo` / `playback` 403 文言のテストを追加する。

## テスト

- `sincromisor-frontend` で `npx biome check`、`npm run typecheck`、`npm run test`、`npm run build` を実行する。
- Playwright で既存の `tests/ui/`（および `tests/auth/passkeyAdminE2E.spec.ts`、狭幅ビューポート確認）を実行し、既存 UI と OBS CSS 契約を壊していないことを確認する。
- リポジトリルートで `npm run tasks:check:structure`、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

不要。既存のトップページ・会話ページ設計の枠内での UX 修正であり、利用者向け案内は後続タスク [task-261230011316-passkey-auth-deployment-and-user-guide](../../documentation/task-261230011316-passkey-auth-deployment-and-user-guide/task.md) で反映する。

## 確認結果

- `sincromisor-frontend` で `npx biome check`、`npm run typecheck`、`npm run test`（202 テストファイル全件 PASS）、`npm run build` がすべて通過した。
- `npm run browser:test:css`（OBS CSS 契約テスト: 開発・本番 × 3 ページ × 2 画面幅 = 12 passed）が通過した。
- リポジトリルートで `npm run tasks:check:structure`（`frontend-structure: strict=6, warnings=0, failures=0`）・`npm run tasks:fixlinks -- --check` が通過した。
- コメント点検: PASS（`authNav.ts` の非侵襲 DOM 変更境界、`talkAuthGuard.ts` の起動前ダイアログ抑止条件、`AuthHeaderBar` の OBS 未認証案内責務を日本語コメントへ反映）。
