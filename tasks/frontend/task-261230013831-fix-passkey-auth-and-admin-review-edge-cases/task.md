# Passkey認証・管理者UIのレース条件・ページング削除ずれ・無効リンク再入力とエラー表示を修正する

## 背景 / 目的

直近の Passkey 認証・管理者コンソール UX 改善の横断レビューで、フロントエンドのエッジケースに関する以下の不具合・改善点を特定した（根拠: 再現済み不具合、安全性・UX 品質）。

1. `InviteRegisterSection.handleCheckToken` が応答順逆転に未対応で、トークン書き換え時に旧トークンの確認結果や候補表示名が混入し得る。
2. URL フラグメント経由（`#invite=` 等）のトークンが無効・期限切れでプレビュー 400 になった際、トークン入力欄が非表示かつ登録ボタンが有効なまま残り、手動再入力へ切り替えられない。
3. `FamilyMemoryTab.handleConfirmDelete` が `item.id` のみでフィルタ（`item.kind` 未照合）しており、途中ページ削除時や新規作成時にページ境界がずれ得る。
4. `AccountSummarySection` のエラー表示が下の Passkey カード側へ出て狭幅で見落としやすく、`MemberUserCard` の全セッション強制失効確認ダイアログに自己実行時のログアウト注意が欠けている。

## 完了条件（受け入れ条件）

- [x] `InviteRegisterSection` で `AbortController` により手動トークン確認の応答順逆転・古い応答適用を防ぎ、アンマウント時も中断すること。
- [x] URL フラグメント由来のトークンがプレビュー失敗した場合に、手動トークン入力モードへ切り替えるボタンを表示し、無効トークンのまま誤送信できない状態にすること。
- [x] `FamilyMemoryTab` の削除反映で `item.id` と `item.kind` の両方を照合し、途中ページ削除時は現在ページを再取得してページ境界のスキップを防ぎ、新規作成時は先頭ページ（`offset = 0`）へ戻って再読み込みすること。
- [x] `AccountSummarySection` の表示名変更・ログアウト失敗エラーを同カード内へ表示して再実行時にクリアし、`MemberUserCard` の全セッション強制失効確認ダイアログに自分自身へ実行した場合のログアウト注意を添えること。

## スコープ境界

- **対象**: `sincromisor-frontend/src/pages/auth/`、`src/pages/admin/`
- **非対象**: バックエンド変更（別タスク [task-261230013831-harden-passkey-auth-cli-log-and-preview-audit](../../sincro-rtc/task-261230013831-harden-passkey-auth-cli-log-and-preview-audit/task.md) で対応）

## テスト

- `sincromisor-frontend` で `npx biome check`、`npm run typecheck`、`npm run test`、`npm run build`
- `npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`
- リポジトリルートで `npm run tasks:check:structure`、`npm run tasks:fixlinks -- --check`

## ドキュメント同期の要否

不要。既存の UI・API 契約の範囲内におけるエッジケース修正である。

## 確認結果

- `sincromisor-frontend` で `npx biome check`、`npm run typecheck`、`npm run test`（202 テストファイル全件 PASS）、`npm run build` がすべて通過した。
- 実 `sincro-rtc` + CDP 仮想認証器での Playwright E2E（`npx playwright test sincromisor-frontend/tests/auth/passkeyAdminE2E.spec.ts`）が通過した（1 passed, 7.9s）。
- リポジトリルートで `npm run tasks:check:structure`（`frontend-structure: strict=6, warnings=0, failures=0`）・`npm run tasks:fixlinks -- --check` が通過した。
- コメント点検: PASS（`useInvitePreview` の応答順逆転防止契約、`FamilyMemoryTab` の途中ページ削除再取得理由を日本語コメントへ反映）。
