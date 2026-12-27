# agent-server家族記憶の非同期統合プロンプト予算・再試行・専用LLM待機と明示起動APIを修正する

## 背景 / 目的

2026-12-28 実装の非同期家族記憶統合（`task-261228000432-agent-server-family-memory-consolidation`）の監査で、以下の不具合と設計乖離が見つかった。

1. `consolidationPrompt.ts` / `consolidationBatchRunner.ts` に文字数・トークン予算上限が未実装で、記憶や未処理会話ログが蓄積すると既定 `llama-server` の `--ctx-size 4096` を超過して HTTP 400（非リトライ）となり、自律統合が永続停止する。
2. 一時失敗で `pending` へ差し戻した行や、起動直後に残存している `pending` / `processing` 行に対しアイドルタイマーが予約されず、次回会話があるまで再実行されない。
3. 専用記憶統合 LLM を指定した構成（`usesConversationLlm === false`）でも会話ストリーム進行中に統合が待機してしまう（設計は会話用 LLM 共用時のみ待機）。
4. 設計文書に記載されている「管理 API からの記憶統合明示実行」エンドポイントが未接続。
5. `consolidationApplier.ts` の `add episode` が `speaker_user_id` の実在・バッチ内出現を検証しておらず、`consolidationLlmClient.ts` に `redirect: "error"` が未指定。

## 完了条件（受け入れ条件）

- [x] `consolidationPrompt.ts` / `consolidationBatchRunner.ts` にトークン予算上限（既定 `--ctx-size 4096` から出力予約分を差し引いた安全な上限）と 1 件あたり文字数上限を導入し、超過時は既存記憶の優先度順切り詰めおよび未処理ログ件数の動的縮小により予算内へ収める。大量の既存記憶・長文ログでも予算を超過しないことを単体テストで確認する。
- [x] `consolidationWorker.ts` / `application.ts` で、起動時に残存 `pending` / `processing` があればタイマーを予約し、リトライ可能失敗で `pending` へ差し戻した場合もバックオフ付きで自動再スケジュールする。単体テストで確認する。
- [x] `application.ts` / `consolidationBatchRunner.ts` で、専用記憶統合 LLM 利用時（`usesDedicatedLlm === true`）は会話ストリーム進行中でも待機せず統合を実行し、共用 LLM 時のみ待機することを単体テストで確認する。
- [x] 管理 API に `POST /api/sincro/family-memory/consolidate` を追加して `familyMemoryConsolidation.triggerNow()` を接続し、管理者認証・CSRF 保護・監査ログ（`family_memory_admin`）を適用する。単体テストで確認する。
- [x] `consolidationApplier.ts` の `add episode` で `speaker_user_id` が既存メンバーまたは `batchSpeakerIds` に一致する場合のみ受理するよう検証し、`consolidationLlmClient.ts` の `fetch` に `redirect: "error"` を設定する。単体テストで確認する。
- [x] `documents/design/backend/services/agent-server.md` と `documents/design/backend/services/family-memory-and-chat-backends.md` に `POST /api/sincro/family-memory/consolidate` および統合プロンプト予算・再試行仕様を同期する。

## 変更範囲

- `sincromisor-server/agent-server/src/mastra/application.ts`
- `sincromisor-server/agent-server/src/mastra/familyMemory/`（`consolidationPrompt.ts`, `consolidationBatchRunner.ts`, `consolidationWorker.ts`, `consolidationApplier.ts`, `consolidationLlmClient.ts`, `adminRoutes.ts`, `adminEndpointHandlers.ts`）
- `sincromisor-server/agent-server/tests/`
- `documents/design/backend/services/agent-server.md`
- `documents/design/backend/services/family-memory-and-chat-backends.md`

## 確認方法

- `npm --prefix sincromisor-server/agent-server run test`
- `npm --prefix sincromisor-server/agent-server run typecheck`
- `npm run tasks:check:structure`
- `npm run check:md`

## 関連

- 依存タスク: [SQLite排他・管理API・ロール境界修正](../task-261228012830-fix-agent-server-family-memory-sqlite-and-admin-guard/task.md)
- 関連タスク: [家族記憶の非同期統合](../task-261228000432-agent-server-family-memory-consolidation/task.md)

## 確認結果

- 独立レビュー APPROVED、独立評価 PASS。
- AgentServer 全試験43件通過。バックオフ間隔と明示起動APIの本文検証を追加確認した。
- 型検査（`npm run check`）、構造検査、Markdown 検査はすべて通過。
- コメント点検: PASS。予算外の行の復帰、専用LLMの待機条件、再試行の所有を明記した。
