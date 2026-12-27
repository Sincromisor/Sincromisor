# agent-server家族長期記憶のSQLite排他・外部キー保証と管理API・ロール境界を修正する

## 背景 / 目的

2026-12-28 実装の `agent-server` 家族長期記憶ストア・管理 API について監査したところ、以下のデータ保全・排他・セキュリティ境界の不整合が見つかった。

1. `application.ts` が同一ローカル SQLite ファイル（`file:/data/mastra.db`）に対し `defaultStore`（`LibSQLStore`）と `familyMemory`（生の `createClient`）の 2 系統クライアントを生成し、かつ `familyMemory/repository.ts` に JS 側トランザクション直列化や単一接続制限がない。並行書き込み時にイベントループ閉塞・`SQLITE_BUSY` が発生し、2 本目以降の接続では `PRAGMA foreign_keys = ON` が効かずメンバー削除時の `ON DELETE CASCADE` が欠落する。
2. `PUT /api/sincro/family-memory/members/:userId` で任意項目 `role` を省略すると、既存 `admin` / `guest` メンバーのロールが `"member"` へ暗黙上書きされる。
3. `normalizeSpeakerRole` が未知の `X-Sincro-Speaker-Role` 値を権限の強い `"member"` へフェイルオープンする。また `X-Sincro-Speaker-Role` 未指定時に `family_members.role === "guest"` の登録済みゲストを `member` 扱いし、自動作成されたプロフィールが `displayName: userId`（例: `local-default`）で `X-Sincro-Speaker-Name` を上書きしてしまう。
4. `SimpleAuth` の Cookie 認証併用ルートでボディ付き操作（`POST`/`PATCH`/`PUT`）に `Content-Type: application/json` や Cookie 認証時の `Origin`/`Sec-Fetch-Site` 検証がない。
5. 管理 API 監査ログへ `actor_user_id`（`principal.id`）が記録されず、`adminItemQueries.ts` の `category`/`user_id` 絞り込みが SQL `LIMIT` 後の JS 側で実行されている。

## 完了条件（受け入れ条件）

- [x] `familyMemory/repository.ts` で書き込みトランザクションを JS 側ミューテックスで直列化し、`concurrency: 1` と `PRAGMA foreign_keys = ON` / `busy_timeout = 5000` を保証したうえで、同一ローカル DB ファイルを使う `defaultStore` と単一クライアントまたはファイル単位書き込みゲート（`@mastra/libsql` と整合する排他）を共有する。並行書き込みおよび `deleteMember` 時の `ON DELETE CASCADE` が正常に動作することを単体テストで確認する。
- [x] `upsertMember` / `PUT /api/sincro/family-memory/members/:userId` で `input.role === undefined` の既存メンバー更新時に既存 `role` を保持し、新規作成時のみ `"member"` を既定とする。単体テストで確認する。
- [x] `normalizeSpeakerRole` は未知の非空ロール値を安全側（`"guest"`）へ倒し、`X-Sincro-Speaker-Role` ヘッダー未指定時に `family_members.role === "guest"` が登録済みであればゲスト扱い（個人記憶・統合キュー抑止）とする。また自動作成メンバーの既定 `displayName` が `X-Sincro-Speaker-Name` を生の `userId` で上書きしないようにし、単体テストで確認する。
- [x] 管理 API のボディ付きルート（`POST`/`PATCH`/`PUT`）で `Content-Type: application/json` を検証（不一致 415）し、Cookie 認証時は同一オリジン（`Sec-Fetch-Site: same-origin` または `Origin` 一致）を要求して非同一オリジンを 403 で拒否する。単体テストで確認する。
- [x] 管理 API 監査ログに `actor_user_id`（`principal.id`）を記録して `logging.ts` の `diagnosticKeys` へ登録し、`adminItemQueries.ts` の `category` / `user_id` 絞り込みを SQL `WHERE` 句へ押し下げる。単体テストで確認する。
- [x] `documents/design/backend/services/agent-server.md` の該当仕様（ロール省略時保持、Content-Type/CSRF 保護、`actor_user_id`）を同期する。

## 変更範囲

- `sincromisor-server/agent-server/src/mastra/application.ts`
- `sincromisor-server/agent-server/src/mastra/logging.ts`
- `sincromisor-server/agent-server/src/mastra/familyMemory/`（`repository.ts`, `schema.ts`, `memberStore.ts`, `adminMemberOperations.ts`, `speakerContext.ts`, `promptProcessor.ts`, `promptSnapshot.ts`, `consolidationHook.ts`, `consolidationApplier.ts`, `adminEndpointHandlers.ts`, `adminRoutes.ts`, `adminItemQueries.ts`）
- `sincromisor-server/agent-server/tests/`
- `documents/design/backend/services/agent-server.md`
- 今回は行わないこと: 非同期記憶統合のプロンプト予算・再試行・明示起動 API（後続タスク `task-261228012837-fix-agent-server-consolidation-budget-retry-and-api` で実施）。

## 確認方法

- `npm --prefix sincromisor-server/agent-server run test`
- `npm --prefix sincromisor-server/agent-server run typecheck`（設定済みの検査コマンドを確認して実行）
- `npm run tasks:check:structure`
- `npm run check:md`

## 関連

- 関連タスク: [家族長期記憶ストア](../task-261228000424-agent-server-family-memory-store/task.md)、[家族記憶メンテナンスHTTP API](../task-261228000432-agent-server-family-memory-admin-api/task.md)、[Passkey認証設計](../../documentation/task-261228000424-passkey-user-auth-and-role-design/task.md)

## 確認結果

- 独立レビュー APPROVED、独立評価 PASS。継承プロパティ名を利用する認証誤判定も修正した。
- AgentServer 全試験38件のうち最終一括実行で37件通過。ログの順序に関する失敗は単独再実行で通過。初回の追加試験データ不備およびMCP試験の失敗も修正・再実行で通過した。
- 型検査（`npm run check`）、構造検査、Markdown 検査は通過。
- 全体ゲートは lint・build 通過、対象外のフロントエンド試験 `vrmInitialization.test.ts` 1件が時間超過した。
- コメント点検: PASS。共有接続・認証・ロール解決・検索境界を確認した。
