# バックエンド: 家族長期記憶と3種のチャットバックエンド

## 要約

- `chat` モードの対話バックエンドを、デプロイ時設定 `SINCRO_CHAT_BACKEND` で `specialist`（既定・現行互換）、`family`（長期記憶・成長する家族キャラクター）、`worker`（`hermes-agent` 等の外部自律エージェント）の 3 種から選択できる構成を定める。
- `family` は [AgentServer](agent-server.md)（Mastra + LibSQL）内に別エージェント `sincromisor-family` と 4 層記憶ストアを持ち、会話中の読み取り専用注入と会話後の非同期自律統合を分離することで、省 VRAM 最小構成と発話取消・投機生成保護を維持する。
- 小型モデルでの誤記憶を補う管理者メンテナンス HTTP API、会話用とは独立した記憶統合用 LLM 設定、および将来の Passkey 認証・ロール連携に向けた識別子境界を定義する。
- 本書は [ADR-261228](../../decisions/ADR-261228-chat-agent-backends-and-family-memory.md) に基づく実装済みの現行設計である。既定動作は [AgentServer](agent-server.md) と [TextProcessor](text-processor.md) の `specialist` 構成で、バックエンド切替・家族記憶・非同期統合・管理APIを利用でき、Passkey認証とユーザー・ロール連携は [Passkey認証とユーザー・ロール管理の統合設計](../../architecture/passkey-auth-and-roles.md) として実装済みである。

## 対象範囲

- **対象**:
    - 3 種のチャットバックエンドの責務・設定・接続契約（`text-processor` ⇔ `agent-server` / 外部 `worker`）
    - `family` 向けの 4 層記憶データモデル、同期読み取り・非同期統合ライフサイクル、管理者メンテナンス HTTP API 契約
    - 将来の Passkey 認証・ユーザー管理と接続するための `user_id` / `role` 境界
- **非対象**:
    - Passkey（WebAuthn）認証プロトコル・セッション管理・管理者向け Web UI の詳細設計（[Passkey認証とユーザー・ロール管理の統合設計](../../architecture/passkey-auth-and-roles.md) および [ADR-261228 Passkey認証とユーザー・ロール管理の統合方式](../../decisions/ADR-261228-passkey-auth-and-role-management.md) を参照）
    - `sincro` / `translate` モードの処理経路、`hermes-agent` 本体の内部仕様

## 3種のチャットバックエンドとデプロイ時切替

| バックエンド | 用途（キャラクターの顔）     | 接続先と実装基盤                                           | 長期記憶                     | 投機的生成 | 配備区分                   |
| ------------ | ---------------------------- | ---------------------------------------------------------- | ---------------------------- | ---------- | -------------------------- |
| `specialist` | 特定分野に詳しいキャラクター | `agent-server` / `sincromisor-character`                   | なし（同一 thread 直近20件） | 対応       | **既定**（`full,chat`）    |
| `family`     | 家族・仲間として成長する存在 | `agent-server` / `sincromisor-family`                      | 4層 LibSQL 記憶＋非同期統合  | 対応       | 標準同梱（設定切替で有効） |
| `worker`     | 自律作業エージェント         | 外部または任意配備の OpenAI 互換 API（例: `hermes-agent`） | 接続先エージェントへ委譲     | **無効**   | 任意構成（既定へ同梱なし） |

### 設定と正本対応

すべての新規環境変数は、[examples/env/chat.env](../../../../examples/env/chat.env)（API キーは [examples/env/secrets.env](../../../../examples/env/secrets.env)、エージェント ID 等の固定既定値は該当 Compose）を設定サンプル・既定値の正本とし、該当 Compose ファイル経由で各サービスへ渡す。既定の `specialist` 運用では新規変数を変更せず起動できる。

| 環境変数                                       | 既定値                     | 消費先           | 役割                                                                         |
| ---------------------------------------------- | -------------------------- | ---------------- | ---------------------------------------------------------------------------- |
| `SINCRO_CHAT_BACKEND`                          | `specialist`               | `text-processor` | 使用するバックエンド（`specialist` / `family` / `worker`）                   |
| `SINCRO_PROCESSOR_MASTRA_AGENT_ID`             | `sincromisor-character`    | `text-processor` | `specialist` 選択時の Mastra エージェント ID（既存維持）                     |
| `SINCRO_PROCESSOR_FAMILY_AGENT_ID`             | `sincromisor-family`       | `text-processor` | `family` 選択時の Mastra エージェント ID                                     |
| `SINCRO_PROCESSOR_WORKER_URL`                  | 空欄（`worker` 時は必須）  | `text-processor` | OpenAI 互換ベース URL（例: `http://hermes-agent:8642`）                      |
| `SINCRO_PROCESSOR_WORKER_MODEL`                | `hermes-agent`             | `text-processor` | `worker` へ渡す `model` 識別子                                               |
| `SINCRO_PROCESSOR_WORKER_API_KEY`              | 空欄（任意）               | `text-processor` | `worker` の Bearer 認証キー（ログ・例外へ出力しない）                        |
| `SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESS` | `false`                    | `text-processor` | `hermes-agent` 向けツール進捗ストリーム抑止フラグ                            |
| `SINCRO_AGENT_MEMORY_LLM_URL`                  | 空欄（会話用 URL を共用）  | `agent-server`   | 記憶統合専用の OpenAI 互換 LLM URL（大型ローカル・外部 API 指定用）          |
| `SINCRO_AGENT_MEMORY_LLM_MODEL`                | 空欄（会話用モデルを共用） | `agent-server`   | 記憶統合専用のモデル名                                                       |
| `SINCRO_AGENT_MEMORY_LLM_API_KEY`              | 空欄（任意）               | `agent-server`   | 記憶統合用 LLM の Bearer 認証キー（ログ・例外・モデル指示へ出力しない）      |
| `SINCRO_AGENT_MEMORY_IDLE_SECONDS`             | `45`                       | `agent-server`   | 確定発話後の無発話待機秒数（`SINCRO_LLAMA_SLEEP_IDLE_SECONDS` より短く保つ） |
| `SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET`      | `512`                      | `agent-server`   | 家族記憶スナップショットのプロンプト注入上限トークン目安                     |

- `SINCRO_CHAT_BACKEND` が未知の値、または選択バックエンドの必須設定が欠落している場合、`sincro` 単独起動を妨げない範囲で明示エラーにより拒否する（`agent-server` は起動時、`text-processor` は引数検証または `chat` 接続時に検証）。

### `worker` バックエンド（OpenAI 互換 / `hermes-agent`）の接続境界

- **エンドポイント**: `POST <SINCRO_PROCESSOR_WORKER_URL>/v1/chat/completions`
- **リクエスト**: `model`、`messages`（新規ユーザー発話）、`stream: true`、`stream_tool_progress`（既定 `false`）、およびセッション識別用の `user: "sincromisor:<session_id>"` と HTTP ヘッダー `X-Session-Id: <session_id>` を送る。API キー設定時は `Authorization: Bearer <key>` を付与する。
- **ストリーム検証**: `choices[0].delta.content` の非空文字列のみを `SpeechPhrases` へ流し、`finish_reason == "stop"` と `data: [DONE]` が揃った場合のみ正常確定する。`length`、エラー、途中 EOF、無受信タイムアウト（既定 30 秒）、HTTP 切断取消は失敗または取消として扱い、保留末尾を確定しない。
- **副作用保護**: `worker` ワーカーは `supports_speculative = False` を宣言し、Go 調停器からの暫定投機要求（`confirmed=false`）を無視する。

## 家族キャラクターの4層長期記憶モデル

家族キャラクターは複数ユーザー×1キャラクターを想定し、ユーザーを完全な他人として隔離せず「家族・仲間」として扱う。既存の `agent-data` ボリューム内 LibSQL（`SINCRO_AGENT_DB_URL`）に以下の 4 層を保持し、追加のデータベースコンテナを要求しない。

| 層    | 名称                     | 保存先・主なテーブル                                        | 性質と更新ルール                                                            |
| ----- | ------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| 第1層 | 人格の核（Core Persona） | 既存 Mastra Editor / `sincromisor-family` 初期指示          | 基本性格・口調・表情コード規約。管理者のみ編集し、自律統合で書き換えない    |
| 第2層 | 家族共有記憶             | `family_shared_memories`                                    | 家族の出来事・共通の予定・家の話題・ルール。全員の会話で参照・更新する      |
| 第3層 | メンバープロフィール     | `family_members`、`family_member_memories`                  | 不変 `user_id` ごとの表示名・呼び方・関係性・好み・近況。家族間で共有可     |
| 第4層 | エピソード・自己成長     | `family_episodes`、`family_self_notes`、`family_memory_fts` | 日付付き会話要約（参加 `user_id` 付き）とキャラクター自身の関心・学び・変化 |

上記に加え、確定済み発話の未統合分を追跡する `family_consolidation_queue` を同じ LibSQL に置く。

### 主なテーブル責務と最小カラム

- `family_members`: `user_id`（主キー）、`display_name`、`nickname`、`relationship`（家族内の続柄・役割）、`role`（`admin` / `member` / `guest`）、`created_at`、`updated_at`
- `family_shared_memories`: `id`、`category`（`fact` / `event` / `rule` / `topic` 等）、`content`、`importance`（1〜5）、`source_session_id`、`created_at`、`updated_at`、`deleted_at`
- `family_member_memories`: `id`、`user_id`（`family_members.user_id` 参照）、`category`、`content`、`importance`、`source_session_id`、`created_at`、`updated_at`、`deleted_at`
- `family_episodes`: `id`、`session_id`、`speaker_user_id`、`occurred_at`、`summary`、`keywords`、`created_at`、`deleted_at`
- `family_self_notes`: `id`、`content`、`importance`、`created_at`、`updated_at`、`deleted_at`
- `family_memory_fts`: 共有記憶・メンバー記憶・エピソードの本文を索引化する FTS5 仮想テーブル（論理削除済みレコードは検索対象外とする）
- `family_consolidation_queue`: `id`、`session_id`、`user_id`、`user_text`、`assistant_text`、`committed_at`、`status`（`pending` / `processing` / `done` / `skipped` / `failed`）、`retry_count`、`processed_at`

## 同期パスと非同期パスの分離

```mermaid
flowchart LR
    TP["text-processor (family)"] -->|"POST /api/agents/sincromisor-family/stream + X-Sincro-Speaker-Id"| AS["agent-server"]
    AS -->|"同期: 読み取り専用・予算内スナップショット注入"| DB[("LibSQL 家族記憶")]
    AS -->|"ストリーム生成"| LLM["会話用 LLM (llama-server)"]
    AS -->|"streamMemory.ts 確定コミット時のみ追記"| Q["family_consolidation_queue"]
    Q -->|"非同期: アイドル/終了時・単一ワーカー"| W["記憶統合ワーカー"]
    W -->|"会話用LLM共用時は待機・JSON検証"| MLLM["記憶統合用 LLM (未指定時は会話用共用)"]
    W -->|"トランザクション反映 (add/update/delete)"| DB
```

### 同期パス（会話中・読み取り専用）

1. `text-processor` は既存の Mastra HTTP 契約（`POST /api/agents/sincromisor-family/stream`）を維持し、話者情報を HTTP ヘッダー `X-Sincro-Speaker-Id`（任意、英数字・`:`・`-`・`_` の 1〜64 文字）および `X-Sincro-Speaker-Name`（任意、URL エンコードまたは UTF-8 安全表現）で渡す。未指定または汎用値の場合は `local-default` へ正規化する。
2. `agent-server` は応答生成前に LibSQL から以下を読み取り、`SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET`（既定 512 トークン目安）に収まるよう優先度順で切り詰めてスナップショットを組み立て、システムコンテキストへ注入する。
    - 優先度 1: 現在の話者プロフィール（呼び方・関係性・上位メンバー記憶）
    - 優先度 2: 重要度の高い家族共有記憶および他メンバーの要約（家族構成）
    - 優先度 3: キャラクターの自己成長メモ（直近・高重要度）
    - 優先度 4: 発話文による FTS5 関連エピソード記憶（上位 2〜5 件）
3. 応答中のツール呼び出しによる記憶書き込みは行わない。これにより初回応答時間（TTFT）への影響を抑え、小型モデルでのツール暴走を防ぐ。
4. 既存の [streamMemory.ts](../../../../sincromisor-server/agent-server/src/mastra/streamMemory.ts) による同一 thread 直列化・未完了応答破棄・投機的生成のステージング保護を `sincromisor-family` にも適用し、**正常確定または投機コミット完了時のみ** `family_consolidation_queue` へ確定発話ペアを積む。

### 非同期パス（自律統合ジョブと最小構成保護）

1. **起動契機**: セッションの最終確定発話から `SINCRO_AGENT_MEMORY_IDLE_SECONDS`（既定 45 秒）経過した時点、または管理 API（`POST /api/sincro/family-memory/consolidate`）からの明示実行で単一ワーカーが処理を開始する。`llama-server` のアイドルスリープ（既定 300 秒）より先に完了させ、不要な再起動待ちを避ける。起動時の処理中行を未処理へ戻し、未処理行があれば自動予約する。一時失敗後も上限までバックオフ付きで処理を再予約する。
2. **単一スロット競合回避**: 記憶統合用 LLM が会話用 `llama-server` と同一接続先の場合、`streamMemory.ts` の進行中ストリームが存在する間は統合の LLM 呼び出しを延期し、`--parallel 1` の会話応答を優先する。プロセス終了時は `AbortSignal` で進行中ジョブを中断・回収する。
3. **自律的な追加・更新・削除**: 未処理発話と関連既存記憶（ID 付き）を記憶統合用 LLM へ渡す。既定4096トークンのうち出力1024・テンプレート128を予約し、入力はUTF-8バイト数による保守的な上限2944以内とする。本文を有限に切り詰め、優先順に記憶を添付し、収まらない発話は後続バッチへ回す。応答は`zod` で厳格検証する単純な JSON パッチ（`add` / `update` / `delete`、対象 `shared` / `member` / `episode` / `self_note`）を受け取る。検証成功時のみ単一トランザクションで LibSQL へ反映し、対象キュー行を `done` に更新する。
4. **小型モデル失敗時の安全フォールバック**: `gemma-4-E2B-it` 等で不正 JSON・スキーマ違反・接続失敗・タイムアウトが発生した場合、既存記憶を一切変更せず `skipped` または `failed`（上限リトライ超過）として記録し、通常会話とプロセス稼働を継続する。

## 管理者ロール向けの記憶メンテナンス境界

小型モデルによる誤記憶や不要記憶を管理者が修正できるよう、`agent-server` の既存 `/api/sincro/...` 名前空間（`127.0.0.1:4111` 限定公開・SimpleAuth 保護）へ記憶メンテナンス HTTP API を設ける。認可判定は将来の Passkey ロール（`admin`）へ差し替え可能なヘルパー関数へ集約する。

| メソッドとパス                                     | 用途                                                       |
| -------------------------------------------------- | ---------------------------------------------------------- |
| `GET /api/sincro/family-memory/items`              | 種別・`user_id`・FTS クエリ・件数上限による記憶一覧と検索  |
| `POST /api/sincro/family-memory/items`             | 共有記憶・メンバー記憶・エピソード・自己成長メモの手動追加 |
| `PATCH /api/sincro/family-memory/items/:id`        | 既存記憶の内容・重要度・カテゴリの修正                     |
| `DELETE /api/sincro/family-memory/items/:id`       | 既存記憶の削除（論理削除および FTS5 からの即時除外）       |
| `GET /api/sincro/family-memory/members`            | 家族メンバー一覧の取得                                     |
| `PUT /api/sincro/family-memory/members/:userId`    | メンバーの表示名・呼び方・関係性・ロールの登録および更新   |
| `POST /api/sincro/family-memory/consolidate`       | 管理者による単一ワーカーの明示実行と結果取得               |
| `DELETE /api/sincro/family-memory/members/:userId` | メンバー登録の削除                                         |

- 全操作は入力を `zod` で検証し、未認証は HTTP 401、不正入力は HTTP 400、対象不在は HTTP 404 を返す。
- 構造化ログには実行主体 ID・操作種別・対象カテゴリ・対象 ID・成否を記録し、記憶本文や認証トークンを記録しない。

## Passkey 認証・ユーザー管理との接続境界

記憶・会話境界では、`sincro-rtc` の Passkey 認証基盤と次の識別子・権限モデルで接続している。

- **不変の `user_id`**: 表示名や呼び方は変更されるため、全記憶の紐付けには不変 ID（`^[A-Za-z0-9:_-]{1,64}$`）を用いる。認証未導入フェーズでは既定のローカルユーザー `local-default` を使用し、検証時は明示的な話者 ID を渡して複数ユーザー挙動を確認する。
- **ロール（`role`）と権限**:
    - `admin`: 人格の核（Studio）・MCP・家族メンバー管理・全記憶メンテナンス API・家族会話（記憶読み書き）
    - `member`: 家族会話（共有記憶・メンバー記憶の読み書き）
    - `guest`: 家族共有記憶の参照のみ（`family_consolidation_queue` へ書き込まない）
- **伝播経路（Passkey 導入後）**: ブラウザー自己申告の `speaker_id` を信用せず、`sincro-rtc` が Passkey 認証済みセッションから確定した `user_id` / `role` を `TextProcessorRequest`（`ChatMessage.speaker_id` / `speaker_name` と追加フィールド `speaker_role`）経由で `text-processor` へ渡し、`agent-server` のヘッダー（`X-Sincro-Speaker-Id` / `X-Sincro-Speaker-Name` / `X-Sincro-Speaker-Role`）へ伝播する。契約変更の詳細は [Passkey認証とユーザー・ロール管理の統合設計](../../architecture/passkey-auth-and-roles.md#認証済み-user_id--role-の伝播と契約変更点) を参照する。

## 可観測性と失敗時の挙動

- `agent-server` の構造化ログへ `family_memory_inject`（注入件数・推定トークン数・所要時間）、`family_memory_consolidate`（対象件数・add/update/delete 件数・成否/スキップ理由・所要時間）、`family_memory_admin`（操作種別・カテゴリ・対象 ID・成否）を追加する。いずれも本文・秘密情報を含めない。
- `text-processor` の `agent_stream` ログへ選択バックエンド種別（`specialist` / `family` / `worker`）と `ttft_ms` を記録し、バックエンド間のレイテンシ比較と障害切り分けを行えるようにする。
- 記憶の読み取りまたは非同期統合が失敗しても、`specialist` の動作および通常会話のフォールバック応答を不必要に停止させない（同期読み取り障害は構造化警告ログ `family_memory_inject` に `outcome: "fallback_empty"` を記録したうえで空記憶として継続する）。

## 変更時チェックリスト

- バックエンド切替設定を変更する場合: [examples/env/chat.env](../../../../examples/env/chat.env)・[examples/env/secrets.env](../../../../examples/env/secrets.env)、[compose/text-processor.yml](../../../../compose/text-processor.yml)、[TextProcessorProcessArgument.py](../../../../sincromisor-server/text-processor/src/text_processor/models/TextProcessorProcessArgument.py)、[TextProcessor](text-processor.md)、[Docker Compose](../../infrastructure/compose.md) を同時確認する。
- 家族記憶スキーマ・API・記憶用 LLM 設定を変更する場合: [compose/agent-server.yml](../../../../compose/agent-server.yml)、[config.ts](../../../../sincromisor-server/agent-server/src/mastra/config.ts)、[application.ts](../../../../sincromisor-server/agent-server/src/mastra/application.ts)、[AgentServer](agent-server.md) を同時確認する。
- 既存契約（`specialist` 動作、MessagePack、フロントエンド RTC）への非破壊維持を各サービスの単体テストと `npm run test:infra:compose` で確認する。

## 参照

- [ADR-261228 3種のチャットバックエンド切替と家族キャラクター長期記憶](../../decisions/ADR-261228-chat-agent-backends-and-family-memory.md)
- [Passkey認証とユーザー・ロール管理の統合設計](../../architecture/passkey-auth-and-roles.md)
- [AgentServer](agent-server.md)
- [TextProcessor](text-processor.md)
- [Docker Compose](../../infrastructure/compose.md)
- [音声パイプラインのWebSocket契約](../../contracts/audio-pipeline-websocket.md)
- [フロントエンドのRTC契約](../../contracts/frontend-rtc.md)
