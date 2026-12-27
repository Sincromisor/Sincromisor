# 管理者ロール向けの家族記憶メンテナンスAPIを実装する

## 背景 / 目的

家族キャラクターの記憶はエージェントによる自律的な追加・更新・削除を基本とするが、既定の小型ローカルモデル（`gemma-4-E2B-it` 等）では誤認識に基づく記憶の誤登録や不要記憶の残留が起こり得る（根拠: ユーザー要求および小型モデルの精度制約）。

管理者が記憶の内容を確認・修正・削除し、家族メンバーの基本情報をメンテナンスできるよう、`agent-server` に管理者認可保護下の記憶メンテナンス HTTP API を提供する。

## 完了条件（受け入れ条件）

- [x] `agent-server` に家族記憶のメンテナンス用 HTTP API（共有記憶、メンバープロフィール・関係性、エピソード記憶、自己成長メモの一覧・検索・作成・更新・削除）を実装していること。
- [x] 全エンドポイントが既存の管理者認証（SimpleAuth）で保護されており、未認証要求を HTTP 401 で拒否すること。将来の Passkey 導入時に `admin` ロール判定へ差し替えやすい認可ヘルパー境界を設けていること。
- [x] 入力ペイロードを `zod` で検証し、不正 ID・形式不正・サイズ上限超過を HTTP 400、存在しない対象を HTTP 404 で返すこと。削除・編集後の状態が次回のプロンプト注入および検索結果へ即座に反映されること。
- [x] メンテナンス操作の監査ログ（操作種別・対象カテゴリ・対象 ID・成否）を、記憶本文や認証トークンを含めずに構造化ログへ記録すること。
- [x] API 仕様（エンドポイント・リクエスト/レスポンス例・管理者の運用手順）を [agent-server.md](../../../documents/design/backend/services/agent-server.md)（および関連設計文書）へ同期していること。

## 設計判断

- 管理エンドポイントは既存の `/api/sincro/...` 名前空間（[application.ts](../../../sincromisor-server/agent-server/src/mastra/application.ts) の `/api/sincro/speculative/:action` と同系列）に配置し、`127.0.0.1:4111` 限定公開および SimpleAuth 保護の前提を維持する。公開フロントエンドからは直接転送しない。
- Web 管理 UI の構築は Passkey 認証・ユーザー管理と一体で配置を決めるため本タスクには含めず、本タスクでは将来の管理 UI および管理者向けコマンド操作の双方から利用できる明確な REST JSON 契約を確立する。
- 自律統合ジョブとの同時更新で不整合が起きないよう、記憶リポジトリのトランザクション境界を通して読み書きする。

## スコープ境界

- **対象**:
    - `sincromisor-server/agent-server/src/mastra/` の管理者向け記憶メンテナンスルート、入力検証、認可ヘルパー境界、監査ログ
    - `sincromisor-server/agent-server/src/mastra/__tests__/` の HTTP ルート単体テスト
    - 設計文書（`agent-server.md` 等）の同期
- **非対象**:
    - ブラウザー向けの記憶メンテナンス画面（フロントエンド UI）
    - Passkey 認証・ユーザー管理データベースの実装（別タスク）
    - 自律記憶統合ジョブの実装（別タスク）

## 実装方針

- [application.ts](../../../sincromisor-server/agent-server/src/mastra/application.ts) のミドルウェア肥大化を防ぐため、記憶メンテナンス API のハンドラ・スキーマは専用モジュールへ分離し、テストから直接かつ HTTP 経由で検証できるようにする。
- 一覧取得にはページングまたは件数上限、検索には FTS5 クエリまたは種別フィルタを設け、大量蓄積時にも安全に参照できるようにする。

## テスト

`sincromisor-server/agent-server/` で次を実行する。

```sh
npm run check
npm test
npm run build
```

追加する単体テストで以下を検証する。

- 認証なし・不正トークンで HTTP 401 となること。
- 共有記憶・メンバー情報・エピソード・自己成長メモの作成・一覧・検索・更新・削除が動作し、更新・削除結果が記憶スナップショット取得へ反映されること。
- 不正 JSON・必須項目欠落・未知 ID に対する HTTP 400 / 404 応答。
- 構造化ログに操作メタデータのみが記録され、記憶本文・認証トークンが出力されないこと。

あわせてリポジトリルートで `npm run tasks:check:structure`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。新設する管理者向け記憶メンテナンス HTTP API の契約と利用手順を [agent-server.md](../../../documents/design/backend/services/agent-server.md) へ同期する。

## 関連

- 依存タスク: [agent-server家族長期記憶ストア](../task-261228000424-agent-server-family-memory-store/task.md)
- 並列タスク: [家族キャラクター記憶の非同期・自律統合ジョブと記憶用LLM分離](../task-261228000432-agent-server-family-memory-consolidation/task.md)
- 関連タスク: [Passkey認証とユーザー・ロール管理の統合設計](../../documentation/task-261228000424-passkey-user-auth-and-role-design/task.md)

## 確認結果

- `sincromisor-server/agent-server/` で `npm run check`（`tsc --noEmit`）通過。
- `sincromisor-server/agent-server/` で `npm test` 通過（25/25 PASS、新設 `familyMemoryAdminApi.test.ts` の 4 テストを含む）。
- `sincromisor-server/agent-server/` で `XDG_CONFIG_HOME=/tmp/sincro-xdg-config npm run build` 通過。
- リポジトリルートで変更対象 Markdown への Prettier `--write` / `--check`、`npm run tasks:check:structure`、`npm run tasks:fixlinks -- --check` がすべて通過。
