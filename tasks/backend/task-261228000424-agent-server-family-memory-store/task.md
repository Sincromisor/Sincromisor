# agent-serverに家族キャラクター用の長期記憶ストアと予算内プロンプト注入を実装する

## 背景 / 目的

[3種のチャットバックエンド切替と家族キャラクター長期記憶の設計・ADR](../../documentation/task-261228000414-chat-agent-backends-and-family-memory-design/task.md) に基づき、`agent-server` に「家族としてのキャラクター」を実現するための記憶永続化と読み取り注入の土台を実装する（根拠: ユーザー要求および最小構成維持の制約）。

既存の `sincromisor-character`（スペシャリスト）の動作・設定・履歴を壊さず共存させたうえで、確定済み発話の記録と、トークン予算内での長期記憶注入を単一の LibSQL 上で実現する。

## 完了条件（受け入れ条件）

- [x] `agent-server` に、既存のスペシャリスト用エージェント（`sincromisor-character`）とは別建てで家族キャラクター用エージェントを登録し、両者が独立した設定・挙動で動作すること。
- [x] LibSQL（`SINCRO_AGENT_DB_URL`）上に、設計文書で定めた家族記憶スキーマ（家族共有記憶、メンバープロフィール・関係性、エピソード記憶、自己成長メモ、および FTS5 検索インデックス）とマイグレーション／リポジトリ層を実装していること。
- [x] 家族キャラクターへの会話要求時に、話者識別子（未指定時は既定ローカルユーザー）と家族共有記憶・関連エピソードを検索し、設定されたトークン予算内に収まるスナップショットを会話開始時プロンプトへ読み取り専用で注入すること（応答中のツール呼び出しによる記憶書き込みを行わないこと）。
- [x] 既存の [streamMemory.ts](../../../sincromisor-server/agent-server/src/mastra/streamMemory.ts) による発話取消・投機的生成のステージング保護を家族キャラクターでも維持し、正常確定・コミットされた会話メッセージだけが記憶更新対象（未統合キュー等）へ記録されること。
- [x] 既存の `sincromisor-character`（スペシャリスト）の会話履歴・テスト・Studio Editor 動作に回帰がないこと。
- [x] 実装に合わせて [agent-server.md](../../../documents/design/backend/services/agent-server.md) および関連設計文書を同期していること。

## 設計判断

- 記憶ストアは既存の LibSQL（`file:/data/mastra.db` または同ボリューム内 DB）で完結させ、追加のデータベースコンテナを要求しない。
- 記憶の紐付けキーは将来の Passkey 認証・ユーザー管理と接続できるよう不変の `user_id` を主キーとする。認証未導入の間は既定ユーザー ID（設計文書で確定した固定値）と、任意の話者識別子指定（検証・開発用）で複数ユーザー動作を確認できるようにする。
- 記憶の抽出・統合（LLM 呼び出し）は [非同期・自律統合ジョブ](../task-261228000432-agent-server-family-memory-consolidation/task.md) へ分離し、本タスクではストア・検索・予算内注入・確定発話の記録フックに責務を絞る。

## スコープ境界

- **対象**:
    - `sincromisor-server/agent-server/src/mastra/` 配下のエージェント定義、記憶ストア・検索・プロンプト注入モジュール、`streamMemory.ts` 連携、`config.ts` / `application.ts`
    - `sincromisor-server/agent-server/src/mastra/__tests__/` の単体テスト追加・更新
    - 設計文書（`agent-server.md` 等）の同期
- **非対象**:
    - LLM を使った非同期の自律記憶統合ジョブ（別タスク）
    - 管理者向け記憶メンテナンス HTTP API（別タスク）
    - `text-processor` 側のバックエンド切替（別タスク）
    - Passkey 認証・フロントエンド UI

## 実装方針

- [application.ts](../../../sincromisor-server/agent-server/src/mastra/application.ts) と [character.ts](../../../sincromisor-server/agent-server/src/mastra/agents/character.ts) の構成に合わせ、家族エージェント生成関数と記憶リポジトリを独立モジュールとして配置する。
- プロンプト注入は入力プロセッサまたはエージェント指示組み立て境界で実行し、トークン予算超過時は優先度（共有記憶・現在話者プロフィール・関連エピソード等）に従って決定論的に切り詰める。
- 構造化ログには既存方針（[agent-server.md](../../../documents/design/backend/services/agent-server.md#運用ログ)）に従い、記憶本文・会話本文・秘密情報を出力せず件数や所要時間などのメタデータのみを記録する。

## テスト

`sincromisor-server/agent-server/` で次を実行する。

```sh
npm run check
npm test
npm run build
```

追加する単体テストで以下を検証する。

- LibSQL 一時ファイル DB でのスキーマ初期化、家族共有・メンバー・エピソード・自己成長メモの CRUD と FTS5 検索。
- 複数ユーザー（家族メンバー）が登録された状態で、話者切替時に共有記憶とメンバー情報がトークン予算内へ正しく組み立てられること。
- 発話取消・投機生成の破棄時に未確定メッセージが記憶更新対象へ混入せず、確定コミット時のみ記録されること。
- 既存の `sincromisor-character` テスト（`memory.test.ts`、`speculativeMemory.test.ts`、`streamDisconnect.test.ts` 等）がすべて通過すること。

あわせてリポジトリルートで `npm run tasks:check:structure`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## 確認結果

- `sincromisor-server/agent-server/` で `npm run check`（`tsc --noEmit`）通過。
- `sincromisor-server/agent-server/` で `npm test` 通過（全 21 テスト成功。新規 7 テスト: 家族記憶プロンプト予算設定検証、一時ファイル LibSQL での 4 層 CRUD・FTS5 検索・論理削除即時除外・キュー遷移・トランザクションロールバック、話者ヘッダー正規化、複数ユーザー切替・予算内切り詰め・ゲスト制限、読み取り障害時の空記憶フォールバック＋警告ログ、実 HTTP での `sincromisor-family` / `sincromisor-character` 共存と投機・切断時キュー保護。既存 14 テストもすべて回帰なし）。
- `sincromisor-server/agent-server/` で `npm run build`（`mastra build --studio && node preserve-dependency-overrides.mjs`）通過。
- リポジトリルートで変更した Markdown に `node_modules/.bin/prettier --check`、`npm run tasks:check:structure`、`npm run tasks:fixlinks -- --check` を実行し通過。
- コメント点検: PASS（新規・変更した `familyMemory/`、`agents/family.ts`、`prompts/family.ts`、`config.ts`、`logging.ts`、`streamMemory.ts`、`application.ts` の公開契約・不変条件・フォールバック理由・リソース所有者を読み手視点で確認）。

## ドキュメント同期の要否

要。家族エージェントの登録・記憶スキーマ・プロンプト注入仕様を [agent-server.md](../../../documents/design/backend/services/agent-server.md)（または関連設計文書）へ同期する。

## 関連

- 依存タスク: [3種のチャットバックエンド切替と家族キャラクター長期記憶の設計・ADR](../../documentation/task-261228000414-chat-agent-backends-and-family-memory-design/task.md)
- 後続タスク:
    - [家族キャラクター記憶の非同期・自律統合ジョブと記憶用LLM分離](../task-261228000432-agent-server-family-memory-consolidation/task.md)
    - [管理者ロール向けの家族記憶メンテナンスAPI](../task-261228000432-agent-server-family-memory-admin-api/task.md)
