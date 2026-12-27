# 家族キャラクター記憶の非同期・自律統合ジョブと記憶用LLM分離を実装する

## 背景 / 目的

[agent-server家族長期記憶ストア](../task-261228000424-agent-server-family-memory-store/task.md) で整備した記憶ストアに対し、確定済み会話ログからエージェント自身が自律的に記憶を追加・更新・統合・削除する非同期処理を追加する（根拠: ユーザー要求、最小構成維持、および単一スロット LLM の実行制約）。

現行既定の `llama-server` は `gemma-4-E2B-it`・`--parallel 1` で動作するため、会話中の推論と競合せず、かつ小型モデルの構造化出力が不安定な場合でも既存記憶を壊さない安全な自律更新が必要である。また、将来的に記憶整理だけを大型ローカルモデルや外部 OpenAI 互換 API へ逃がせるよう、記憶統合用 LLM 設定を会話用と分離する。

## 完了条件（受け入れ条件）

- [x] 確定コミット済みの会話ログを対象に、セッション終了または一定時間の無発話アイドル時に非同期で起動する記憶統合ワーカーを `agent-server` に実装していること。
- [x] 記憶統合ワーカーが LLM 応答を検証し、家族共有記憶・メンバープロフィール・エピソード要約・自己成長メモの自律的な追加・更新・重複統合・不要項目の削除（または整理）をトランザクション単位で LibSQL へ反映できること。
- [x] 小型モデルによる不正 JSON・スキーマ違反・接続失敗・タイムアウトが発生した場合、既存記憶を破壊せず未統合状態または安全スキップとして記録し、通常の会話応答へ悪影響を与えないこと。
- [x] 会話ストリームが進行中の場合は記憶統合の LLM 呼び出しを待機または延期し、単一スロット（`--parallel 1`）の会話レイテンシと競合しないこと。プロセス終了時には進行中の統合処理を安全に停止・回収すること。
- [x] 記憶統合専用の LLM 接続先・モデル・API キー（任意）を環境変数で独立指定でき、未指定時は既存の会話用 `SINCRO_AGENT_LLM_URL` / `SINCRO_AGENT_LLM_MODEL` を共用すること（`config.ts`、`compose/agent-server.yml`、`examples/compose.env` を同期）。
- [x] 記憶統合の実行結果（成否、更新件数、スキップ理由、所要時間）を本文・秘密情報なしで構造化ログへ記録し、[agent-server.md](../../../documents/design/backend/services/agent-server.md) と [compose.md](../../../documents/design/infrastructure/compose.md) を同期していること。

## 設計判断

- 外部境界（環境変数）の正本対応:
    - 設定サンプル: [examples/compose.env](../../../examples/compose.env)
    - 受け渡し: [compose/agent-server.yml](../../../compose/agent-server.yml)
    - 検証・消費: [config.ts](../../../sincromisor-server/agent-server/src/mastra/config.ts) および記憶統合クライアント
    - 記憶用外部 API キーを設定した場合も、ログ・エラーメッセージ・モデル指示へ秘密値を含めない。
- アイドル統合のタイミングは `llama-server` のアイドルスリープ（`SINCRO_LLAMA_SLEEP_IDLE_SECONDS`、既定 300 秒）より十分短い時間に設定可能とし、会話終了直後に記憶整理を完了してから VRAM 解放へ遷移できるようにする。
- 記憶統合が重複実行されないよう、未統合メッセージのカーソル／処理済みマークを LibSQL 側で管理し、同一会話の再処理による重複記憶を防ぐ。

## スコープ境界

- **対象**:
    - `sincromisor-server/agent-server/src/mastra/` の記憶統合ワーカー、LLM クライアント設定、構造化出力スキーマ検証、`config.ts` / `application.ts` / 終了フック
    - `compose/agent-server.yml`、`examples/compose.env`
    - `sincromisor-server/agent-server/src/mastra/__tests__/` の単体テスト
    - 設計文書（`agent-server.md`、`compose.md`、`logging.md` 該当箇所）の同期
- **非対象**:
    - 管理者向け記憶メンテナンス HTTP API（別タスク）
    - `text-processor` のバックエンド切替・`hermes-agent` 連携（別タスク）
    - 実運用向けプロンプトの長期間チューニングや外部ベンチマーク評価

## 実装方針

- 記憶統合ワーカーは `agent-server` プロセス内の有界な非同期キュー＋単一ワーカーとして実装し、`streamMemory.ts` のアクティブストリーム状態を参照して会話進行中の競合を避ける。
- 記憶更新パッチは `zod` で厳格検証し、追加・更新・削除の操作を最小の単純スキーマに抑えて小型ローカルモデルでも成功しやすくする。
- 外部 API を記憶統合用に指定する場合に備え、リクエストのタイムアウト・リトライ上限（過度な再試行を避ける）・`AbortSignal` による終了時キャンセルを組み込む。

## テスト

`sincromisor-server/agent-server/` で次を実行する。

```sh
npm run check
npm test
npm run build
```

追加する単体テスト（スタブ HTTP LLM サーバーを使用）で以下を検証する。

- 確定済み会話から共有記憶・メンバー情報・エピソード・自己成長メモの追加・更新・削除が反映され、同一ログが二重処理されないこと。
- LLM が不正 JSON・スキーマ違反・HTTP 500・タイムアウトを返しても既存記憶が維持され、例外がプロセスを落とさないこと。
- 会話ストリーム進行中は統合ジョブが待機し、完了後に処理されること。
- 記憶用 LLM 未指定時は会話用設定へフォールバックし、明示指定時は専用接続先・認証ヘッダーを使うこと（認証値がログへ漏れないこと）。

あわせてリポジトリルートで `npm run tasks:check:structure`、`npm run infra:test:compose`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。記憶統合ワーカーの動作、環境変数、ログ項目を [agent-server.md](../../../documents/design/backend/services/agent-server.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[logging.md](../../../documents/design/infrastructure/logging.md) へ同期する。

## 関連

- 依存タスク: [agent-server家族長期記憶ストア](../task-261228000424-agent-server-family-memory-store/task.md)
- 並列タスク: [管理者ロール向けの家族記憶メンテナンスAPI](../task-261228000432-agent-server-family-memory-admin-api/task.md)

## 確認結果

- `sincromisor-server/agent-server/`:
    - `npm run check`: PASS
    - `npm test`: PASS（34件成功・0件失敗。新規追加の `familyMemoryConsolidation.test.ts` および `config.test.ts` / `logging.test.ts` 追加ケースを含む）
    - `XDG_CONFIG_HOME=/tmp/sincro-xdg-config npm run build`: PASS
- リポジトリルート:
    - `npm run tasks:check:structure`: PASS（`frontend-structure` / `backend-structure` ともに failures 0）
    - `docker compose --env-file examples/compose.env config --quiet`: PASS
    - `npm run infra:test:compose`: PASS（16件成功・0件失敗）
    - `node_modules/.bin/prettier --check`（変更 Markdown 4 ファイル）: PASS
    - `npm run tasks:fixlinks -- --check`: PASS
