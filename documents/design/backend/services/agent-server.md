# バックエンド: AgentServer

## 要約

`agent-server`はMastra APIとStudio Editorを同じコンテナで提供する。
同梱 llama-server または指定の OpenAI 互換 API へ接続し、指示と会話履歴を単一のローカルlibSQLへ保存する。
TextProcessorのchat入口はこのサービスへ接続し、Mastraのストリームを既存の音声処理契約へ変換する。

## 構成と起動

実装は `sincromisor-server/agent-server/`、配備は `Docker/agent-server/`と `compose/agent-server.yml`。
Mastra CLI 1.43.0、core 1.89.0、Editor 0.18.1、Memory 1.44.0、libSQL 1.34.0、MCPClient 2.13.0をロックし、
`mastra build --studio`の本番成果物をNode 24.24.0で実行する。
StudioのAPI接続先は `MASTRA_AUTO_DETECT_URL=true`によりページと同一オリジンにする。
待受アドレス `0.0.0.0`をブラウザー向けURLとして使わない。

`chat` プロファイルでは既定（`SINCRO_LLM_ENGINE=llama`）で llama-server の死活確認成功を待つ。
AgentServer・ホスト共有の `consul-agent`（同梱時は llama-server も含む）は `restart: unless-stopped` でホスト再起動後も復帰する。
手動停止したコンテナは自動復帰しない。Docker再起動時はComposeの依存待機を実行しないため、LLMのロード完了までは生成が失敗し得る。
内部は `0.0.0.0:4111`、ホスト公開は `127.0.0.1:4111`のみ。
公開フロントから管理画面へ転送しない。設定サンプルの正本は `examples/env/chat.env`（`SINCRO_LLM_ENGINE` は `examples/compose.env`、`SINCRO_AGENT_ADMIN_TOKEN`・`SINCRO_AGENT_LLM_API_KEY`・`SINCRO_AGENT_MEMORY_LLM_API_KEY` は `examples/env/secrets.env`、`llama-server` 詳細は `examples/env/advanced.env`）。

- `SINCRO_AGENT_ADMIN_TOKEN`: 管理者トークン。未指定なら初期化コンテナが生成・保存した値を使う。明示する場合は32文字以上を必須とする。
- `SINCRO_LLM_ENGINE`: `llama`（既定）または `external`。未知の値や設定不備ではキー名だけを示して起動を拒否する。
- `SINCRO_AGENT_LLM_URL`: HTTP(S) のベース URL（既定 `http://llama-server:8080/v1`）。認証情報とフラグメントは禁止し、`external` ではホスト `llama-server` を拒否する。会話は `api: "chat"` で `/chat/completions` を使う。
- `SINCRO_AGENT_LLM_API_KEY`: 任意の Bearer 認証キー。空欄なら Authorization ヘッダーを省略し、改行を含む値や空白だけの値は拒否する。
- `SINCRO_AGENT_LLM_MODEL`: 既定は`gemma-4-E2B-it`。配布構成でE4B/Q14へ変更する際は[本体とAPI別名の対応](../../infrastructure/compose.md#チャット用llm)に従う。接続先 `llama-server` の省VRAM推論設定（Flash Attention・KVキャッシュ `q8_0`・バッチ `512/256`）、アイドル時VRAM解放（`SINCRO_LLAMA_SLEEP_IDLE_SECONDS`、既定 `300` 秒・`0` で無効。スリープ明け初回はモデル再読込みで遅延が生じるが、E2B実測では約1.4秒で `MastraClient` の無受信30秒上限内に自動復帰する。大きいモデルや低速ストレージで遅延を避けたい場合は `0` で常駐維持する）およびCPUオフロード（`SINCRO_LLAMA_GPU_LAYERS` / `SINCRO_LLAMA_NO_KV_OFFLOAD`）は [チャット用LLM](../../infrastructure/compose.md#チャット用llm) で調整する。
- `SINCRO_AGENT_DB_URL`: Compose内で `file:/data/mastra.db`に固定する。
- `SINCRO_AGENT_MEMORY_LLM_URL`: 家族キャラクター（`sincromisor-family`）の記憶統合専用 OpenAI 互換 LLM のベース URL（任意。未指定・空欄時は会話用 `SINCRO_AGENT_LLM_URL` を共用）。
- `SINCRO_AGENT_MEMORY_LLM_MODEL`: 記憶統合専用のモデル名（任意。未指定・空欄時は会話用 `SINCRO_AGENT_LLM_MODEL` を共用）。
- `SINCRO_AGENT_MEMORY_LLM_API_KEY`: 記憶統合専用 LLM の Bearer 認証キー。専用キーを優先し、専用 URL と専用キーがともに未指定のときだけ会話用キーを引き継ぐ。
- `SINCRO_AGENT_MEMORY_IDLE_SECONDS`: 確定発話から非同期記憶統合を開始する無発話待機秒数（正の数、上限 `86400`、既定 `45` 秒。`SINCRO_LLAMA_SLEEP_IDLE_SECONDS` より短く保つ）。
- `SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET`: 家族キャラクター（`sincromisor-family`）の長期記憶スナップショット注入上限トークン目安。既定は `512`（正の整数のみ受理）。

既定の `.env`は `full,chat`を選び、`docker compose up`でモデル取得と認証準備を自動実行する。
[初期化の流れ](../../infrastructure/compose.md#ローカル起動の原則)と
[認証情報の保存](../../infrastructure/storage.md#サービス間の認証)を参照する。

死活確認はイメージ内のNodeが認証付き `GET /api/agents`を呼ぶ。
設定が不足している場合は、秘密値を含めずキー名だけをエラーに示し、起動を拒否する。
モデル一覧の定期外部取得とMastraのテレメトリーは無効にする。

## エージェント定義とプロンプトの編集

`src/mastra/`内の編集箇所は次のとおり。

- [agents/character.ts](../../../../sincromisor-server/agent-server/src/mastra/agents/character.ts): スペシャリスト用キャラクター定義（`sincromisor-character`）、生成設定、履歴設定。`createCharacterAgent`がモデルと保存領域を受け取る。
- [prompts/character.ts](../../../../sincromisor-server/agent-server/src/mastra/prompts/character.ts): スペシャリスト用初期プロンプト。会話指示だけを変更するときはこのファイルを編集する。
- [agents/family.ts](../../../../sincromisor-server/agent-server/src/mastra/agents/family.ts): 家族キャラクター定義（`sincromisor-family`）。応答中の記憶書き込みツールを持たず、会話開始時に読み取り専用の長期記憶スナップショットを注入する。
- [prompts/family.ts](../../../../sincromisor-server/agent-server/src/mastra/prompts/family.ts): 家族キャラクターの初期プロンプト（第1層: 人格の核）。Studioの公開済み設定がある場合はそちらが優先される。
- `src/mastra/familyMemory/`: 単一LibSQL上の4層記憶スキーマ・FTS5検索（[schema.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/schema.ts)・[repository.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/repository.ts)）、話者ヘッダー解析（[speakerContext.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/speakerContext.ts)）、優先度順・予算内プロンプト注入（[promptSnapshot.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/promptSnapshot.ts)・[promptProcessor.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/promptProcessor.ts)）、確定発話キュー連携と非同期自律統合ワーカー（[consolidationHook.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/consolidationHook.ts)・[consolidationSchema.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/consolidationSchema.ts)・[consolidationPrompt.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/consolidationPrompt.ts)・[consolidationLlmClient.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/consolidationLlmClient.ts)・[consolidationApplier.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/consolidationApplier.ts)・[consolidationBatchRunner.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/consolidationBatchRunner.ts)・[consolidationWorker.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/consolidationWorker.ts)）、および管理者向け記憶メンテナンス HTTP API（[adminAuth.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/adminAuth.ts)・[adminSchemas.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/adminSchemas.ts)・[adminRoutes.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/adminRoutes.ts)）。
- [conversationModel.ts](../../../../sincromisor-server/agent-server/src/mastra/conversationModel.ts): 会話用モデルの `ModelRouterLanguageModel` ラッパー。HTTP 開始前の例外、ストリーム受信途中のエラー、Studio 一括生成の失敗から接続先 URL・認証情報・外部エラー自由文を除去し、既知属性だけを後段へ渡す。
- [application.ts](../../../../sincromisor-server/agent-server/src/mastra/application.ts): 接続先、保存領域、家族記憶リポジトリ、認証、MCP、Editorを組み立て、`sincromisor-character`と`sincromisor-family`を登録する。

コード変更はビルドとサービス再作成で反映する。Studioの公開済み指示がある場合はそちらが優先されるため、稼働中の指示変更はEditorで編集・公開する。
`npm run build`の後処理は、`package.json`の依存上書きをMastraの配布用の依存定義ファイルへ引き継ぎ、配布側のロックと導入済みパッケージを更新する。Mastra単体のビルドではこの指定が失われるため、コンテナも同じnpmスクリプトを使う。
Pythonの呼出先と保存済み設定を引き継ぐ場合、登録キーとエージェントIDの `sincromisor-character`を維持する。

## 管理者認証とEditor

サインイン、指示の保存・試行・公開の操作は[Mastra Studio利用ガイド](../../../guides/mastra-studio.md)を参照する。
SimpleAuthはEmailを利用者識別に使わず、トークンで管理者を判定する。
ログインCookieとBearer認証でStudioとAPIを共通に保護し、会話ユーザー登録やRBACは追加しない。
資格情報をURL、モデルの指示、ログ、公開検証資料へ入れない。
Editorの下書きは公開前の通常APIへ反映せず、Publish後に反映する。
コードの標準指示は日本語会話と任意の先頭表情コード `^N`。省略時は既存契約の標準表情になる。
Gemmaで必須の本文形式がツール選択を妨げることを確認したため、ツール呼出しへ表情コードを強制しない。Editorの既定動作を使い、指示とツールには公開済み設定を優先する。コード定義エージェントではモデル編集を有効にしていないため、モデルと接続先は`SINCRO_AGENT_LLM_MODEL/URL`から構築する。保存済みモデルの値はこの選択を上書きしない。返答本体を切り替えても既存の指示・ツール・履歴は維持する。
初期化で保存済み指示を上書きしない。エージェントID `sincromisor-character`、モデルと実行設定はコード側に置く。

## 管理者トークンの変更

`env/secrets.env`の `SINCRO_AGENT_ADMIN_TOKEN`を32文字以上のランダム値へ変更し、
`docker compose down` → `docker compose up -d`で再作成する。
`SINCRO_PROCESSOR_MASTRA_TOKEN`が空欄なら同じ値を利用する。
別途設定している場合は、その値も新しい管理者トークンへ合わせる。
管理画面は新しいトークンでログインし直す。会話履歴と公開した指示は `agent-data`に残る。

空欄へ戻すと、`service-auth`に保存済みの自動生成トークンを再利用する。
毎回生成し直したり、最後に指定した手動トークンを自動生成値として保存したりはしない。
`down -v`は認証と会話の保存ボリュームも削除するため、キー変更の手順には使わない。

## 管理者のMCP接続

現時点の接続設定は `/data/mcp.json`。未配置または `{"servers": {}}`ならMCPを使わない。
管理者がローカルJSONを編集し、専用永続領域へコピーして再作成する。
接続先と認証はこのファイル、使用ツールの選択・公開はStudioのEditorで扱う。
会話ユーザーは公開されたツールを管理者の権限で利用する。ユーザー別資格情報は設けない。

```json
{
    "servers": {
        "local": {
            "url": "http://managed-mcp:8080/mcp",
            "headers": { "Authorization": "Bearer 設定する資格情報" },
            "timeoutMs": 20000
        }
    }
}
```

サーバー識別子は英小文字で始まる英小文字・数字・ハイフン、接続先はHTTP(S)とする。
認証情報をURLやエージェントの指示へ埋め込まない。認証ヘッダーはモデルへ渡さない。
`timeoutMs`は省略時20000ミリ秒、上限も20000ミリ秒で、Pythonの無受信30秒より先に失敗を通知する。
設定は[空の例](../../../../examples/mcp.json)から作り、秘密を含む実ファイルはGitへ追加しない。

```sh
chmod 600 /path/to/private/mcp.json
docker cp /path/to/private/mcp.json sincromisor-agent-server-1:/data/mcp.json
docker compose exec -u root agent-server chown node:node /data/mcp.json
docker compose exec -u node agent-server chmod 600 /data/mcp.json
docker compose --profile chat up -d --force-recreate --no-deps agent-server
```

ファイルは `agent-data`に保持される。JSONや設定が不正な場合、または管理者以外に読取り権限がある場合は、起動を拒否する。
接続・一覧取得の失敗はサーバー名だけを記録して、その接続のツールを登録せず通常会話を起動する。
設定を直した後も再作成する。正常接続から得た `接続識別子_ツール名`がStudioのTools選択に現れる。
EditorのToolsで選択してSave New Version、Publishを行う。選択しないツールは会話へ渡さない。
Studio内のMCP Serversで任意ヘッダーを保存する経路は、この構成では使わない。

MCPClientは接続と非同期終了hookを所有し、プロセス終了時に切断完了を待つ。
`Mastra.shutdown()`単独ではMCP接続を閉じないため、同一プロセス内の試験は登録結果の `disconnect()`を明示的に待つ。
呼出しには要求のAbortSignalを渡す。ツールエラーと時間切れは出力processorで会話を中断し、成功した回答として扱わない。
MCPエラー全文・接続認証・サーバーのログをモデルや公開ログへ流さない。

`mcp.ts`の設定スキーマ・`parseMcpConfig`と接続処理はファイルI/Oから分けている。
将来WebUIを追加する場合も同じ設定境界を使い、管理者認証下で `/data/mcp.json`を更新する。
現在は設定変更APIや画面、稼働中の接続入替えは提供しない。

## 会話履歴

Pythonからの会話は固定resource `sincromisor-local`とthread `sincromisor:${session_id}`を指定する。
毎回新しい発話だけを送り、表示用履歴を再投入しない。
同じthreadでは直近20件を使い、別threadやStudioが作る試験用threadの履歴を混入させない。
working memory、semantic recall、observational memoryは無効で、セッション横断の記憶は作らない。
失敗後はWebSocketを終了し、新セッションで中断threadを再利用しない。

現行の既定構成（`specialist` / `sincromisor-character`）を維持したまま、別建ての家族キャラクター（`sincromisor-family`）を同じコンテナ・単一LibSQL上で提供する。家族キャラクターの長期記憶スキーマ、同期読み取り注入、非同期統合・管理者APIの全体設計は [家族長期記憶と3種のチャットバックエンド](family-memory-and-chat-backends.md) および [ADR-261228](../../decisions/ADR-261228-chat-agent-backends-and-family-memory.md) を参照する。

- `sincromisor-family` への要求（`POST /api/agents/sincromisor-family/stream`）では、HTTPヘッダー `X-Sincro-Speaker-Id`（英数字・`:`・`-`・`_` の1〜64文字、未指定・不正時は `local-default`）、`X-Sincro-Speaker-Name`（URLデコード・制御文字除去）、`X-Sincro-Speaker-Role`（`admin` / `member` / `guest`、未指定時は登録済みの `guest` を保持し、それ以外は `member`、未知の非空値は `guest`）を解析し、優先度順で `SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET` に収まるスナップショットを読み取り専用でシステムコンテキストへ注入する。`guest` ロールは家族共有記憶のみを参照し、統合キューへ書き込まない。自動作成されたプロフィールの表示名がIDと同じ場合はヘッダーの表示名を優先する。
- 記憶読み取り障害時は構造化警告ログ（`family_memory_inject`、`outcome: "fallback_empty"`）を記録したうえで、空記憶スナップショットとして通常会話を継続する。
- `streamMemory.ts` の同一thread直列化・未完了応答破棄・投機ステージング保護は `sincromisor-family` にも適用し、正常確定または投機コミット完了時のみ `family_consolidation_queue` へ確定発話ペアを追記する（`sincromisor-character` の会話および未確定・取消・破棄発話は混入しない）。
- `family_consolidation_queue` へ積まれた確定発話ペアは、最終確定発話から `SINCRO_AGENT_MEMORY_IDLE_SECONDS`（既定 45 秒）経過した無発話アイドル時（または管理 API の明示起動）に単一ワーカーが非同期統合する。会話用 LLM 共用時の会話ストリーム進行中は `streamMemory.ts` のアクティブストリーム監視で LLM 呼び出しを待機・延期し、単一スロット（`--parallel 1`）の会話レイテンシと競合させない。専用 LLM は会話ストリームを待たない。起動時の未処理・処理中の行も予約し、一時失敗は上限まで待機時間を増やして自動再試行する。
- 統合入力は既定の4096トークンから出力1024・テンプレート128を予約した2944トークン以内（UTF-8バイト数による保守的な上限）とする。各本文を有限に切り詰め、優先順に記憶を添付し、収まらない発話は未処理のまま後続バッチへ回す。
- 記憶統合用 LLM（未指定時は会話用 `SINCRO_AGENT_LLM_*` 共用、指定時は専用 OpenAI 互換 `/chat/completions` と Bearer 認証）からの応答は `zod` で厳格検証（`add` / `update` / `delete`、対象 `shared` / `member` / `episode` / `self_note` とロールを除く `member_profile`）し、検証成功時のみ単一トランザクションで LibSQL 反映とキュー行の `done` 化を行う。不正 JSON・スキーマ違反・存在しない ID 参照では既存記憶を変更せず `skipped`、HTTP 異常・接続失敗・タイムアウトではリトライ上限後に `failed` として記録し、プロセス終了時は `AbortSignal` で進行中の統合リクエストとタイマーを安全に中断・回収する。

## Pythonから使うHTTP契約

採用版の実HTTPで確認した標準APIを使う（2026-09-15）。
`POST /api/agents/sincromisor-character/stream`に `Authorization: Bearer <管理者トークン>`と
`Content-Type: application/json`を付ける。

```json
{
    "messages": [{ "role": "user", "content": "こんにちは。" }],
    "memory": {
        "resource": "sincromisor-local",
        "thread": "sincromisor:セッションID"
    }
}
```

HTTP 200の `text/event-stream`として、空行区切りの `data: <JSON>`を返す。
本文は `type: text-delta`の `payload.text`。`^`と数字が別イベントになる場合がある。
`step-finish`は途中ステップであり、会話全体の終端ではない。
`finish`の `payload.stepResult.reason`が `stop`、`isContinued`がfalseで、その後に `data: [DONE]`が来た場合だけ成功とする。
`length`、`error`、取消、承認待ち・中断、終端前EOFは成功として扱わない。
ツール入力・結果・推論・`finish`内の重複した全文は読み上げない。

秘密情報と非必須項目を除いた実イベント例は
[正常応答](../../../../sincromisor-server/text-processor/tests/fixtures/mastra/normal.sse)と
[上限到達](../../../../sincromisor-server/text-processor/tests/fixtures/mastra/length.sse)、
[LLM接続失敗](../../../../sincromisor-server/text-processor/tests/fixtures/mastra/error.sse)に置く。
構造の例であり、全フィールドのコピーではない。

## 取消と失敗

会話エージェントは `durable: false` を指定し、Mastraの再接続用ストリームを無効にする。
標準HTTPサーバーが要求のAbortSignalを生成と実行中のMCPへ渡し、ストリーム読取りも切断時に取り消す。
MCPが中断された後の再送や次のモデル要求は行わない。実行済みのツール操作の扱いはツール自身の契約に従う。
実Gemmaで生成中のHTTPを切断し、llama-serverの稼働スロットが停止することを確認している。
独自のプロキシや取消用ルートは追加しない。
エージェントとモデル呼出しの `maxRetries`は0、最大ステップは5とし、会話全体を自動再実行しない。
本文生成全体を一律30秒で打ち切らず、呼出元は接続・無受信待ちを管理する。

## 保存領域

専用の `agent-data`ボリュームを `/data`へマウントする。サービスはUID 1000のnodeユーザーで動き、
保存先の権限は700とする。Editorの設定と会話履歴を同じlibSQLに保存し、再作成で維持する。
削除を伴う `down -v`は設定と履歴を失うため、通常の再作成では使わない。
詳細は[保存領域](../../infrastructure/storage.md)を参照する。

## 採用版の制限

libSQLはStudioのフィードバック一覧に未対応のため、`MastraCompositeStore`の `observability`保存領域を明示的に無効化する。
`/api/observability/feedback`などの監視APIは未対応を示す501を返す。
採用StudioのInbox件数取得は501でも定期取得するため、一覧のGETだけは前段の処理で共通のSimpleAuthによる認証を確認し、例外ログを出さずに501を返す。
ブラウザーの開発者コンソールには501が残る。監視機能対応時はこの前段処理と保存領域の無効化を同時に撤去する。
監視履歴・フィードバック管理はこの構成の対象外である。Editorと会話履歴は従来と同じlibSQLへ保存する。
Pythonの生成API・認証・ストリーム契約は変更しない。

## 一次資料

2026-09-15に確認した範囲は本番Studio配備、SimpleAuth、コード定義エージェントのEditor上書き、thread内のMemoryである。

- [Studio配備](https://mastra.ai/docs/studio/deployment)
- [Studio認証](https://mastra.ai/docs/studio/auth)
- [Editor](https://mastra.ai/docs/studio/editor)
- [会話履歴](https://mastra.ai/docs/memory/message-history)

## 家族記憶メンテナンスHTTP API（管理者向け）

小型ローカルモデルによる誤記憶の修正や家族メンバー情報の管理を行うため、`/api/sincro/family-memory/...` 名前空間に管理者向け REST JSON API を提供する。`127.0.0.1:4111` 限定公開および `SimpleAuth`（`Authorization: Bearer <管理者トークン>` または Studio ログイン Cookie）で保護し、公開フロントエンドからは直接転送しない。認可判定は [adminAuth.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/adminAuth.ts) の `authorizeFamilyMemoryAdmin` に集約しており、`SimpleAuth` 検証に加えて `sincro-rtc` 管理プロキシが付与する `X-Sincro-Speaker-Role`（付与時は `admin` 以外を HTTP 403 拒否）と `X-Sincro-Admin-User-Id`（形式 `^[A-Za-z0-9:_-]{1,64}$` 検証済み値を監査ログ `family_memory_admin` の `actor_user_id` へ相関記録。不正形式は HTTP 403）を検査する。ホスト直接 `127.0.0.1:4111`＋`SimpleAuth` の既存運用では両ヘッダー未指定のまま従来どおり利用できる。

| メソッドとパス                                     | 主な入力・クエリ                                                                                                    | 正常応答                                   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `GET /api/sincro/family-memory/items`              | `kind`、`category`、`user_id`、`query`（FTS5検索）、`limit`（既定50/上限100）、`offset`（上限400）                  | `200` `{ items, total, limit, offset }`    |
| `POST /api/sincro/family-memory/items`             | `kind`（`shared` / `member` / `episode` / `self_note`）と種別ごとの必須項目                                         | `201` `{ item }`                           |
| `PATCH /api/sincro/family-memory/items/:id`        | 種別に応じた更新項目（`category` / `content` / `importance` / `summary` / `keywords` / `occurred_at`、任意 `kind`） | `200` `{ item }`                           |
| `DELETE /api/sincro/family-memory/items/:id`       | 任意クエリ `kind`                                                                                                   | `200` `{ deleted: true, id, kind }`        |
| `GET /api/sincro/family-memory/members`            | `limit`（既定100/上限100）、`offset`（上限400）                                                                     | `200` `{ members, total, limit, offset }`  |
| `PUT /api/sincro/family-memory/members/:userId`    | `display_name`、任意 `nickname`・`relationship`・`role`（`admin` / `member` / `guest`）                             | 新規 `201` / 更新 `200` `{ member }`       |
| `POST /api/sincro/family-memory/consolidate`       | 空のJSONオブジェクト、または本文なし                                                                                | `200` 統合結果と件数（失敗・取消は `503`） |
| `DELETE /api/sincro/family-memory/members/:userId` | クエリなし（配下のメンバー記憶と FTS5 索引も同一トランザクションで削除）                                            | `200` `{ deleted: true, user_id }`         |

- **検証とエラー契約**: 全入力を [adminSchemas.ts](../../../../sincromisor-server/agent-server/src/mastra/familyMemory/adminSchemas.ts) の `zod` スキーマで厳格検証する（未知キー拒否、JSON 本文上限 32 KiB）。未認証・不正トークンは `401`、権限不足は `403`、不正 JSON・ID 形式不正・上限超過・種別不整合パッチは `400`、存在しない ID や未登録メンバー（`kind: "member"` 作成時を含む）は `404`、未対応メソッドは `405` を `{ "error": "..." }` で返す。
- **更新操作の保護**: `POST`・`PATCH`・`PUT` は `Content-Type: application/json` が必要（不一致は `415`）。Cookie 認証時の更新・削除には同一オリジン（`Sec-Fetch-Site: same-origin` または `Origin` 一致）が必要で、非同一オリジンは `403` とする。メンバー更新時に `role` を省略すると既存値を保持し、新規作成時だけ `member` を既定とする。
- **即時反映と整合性**: すべての作成・更新・論理削除は `FamilyMemoryRepository.withTransaction` 内で本体テーブルと FTS5 索引を原子的に更新するため、直後のプロンプト注入および FTS5 検索結果へ即座に反映される。Mastra の保存領域と家族記憶は単一の SQLite 接続を共有し、JS 側でトランザクションの終了まで全接続操作を直列化する。WAL、外部キー制約、5000 ms のロック待機を設定する。カテゴリ・話者の絞り込みは SQL の件数制限前に適用する。

リクエスト例（`POST /api/sincro/family-memory/items`）:

```json
{
    "kind": "shared",
    "category": "event",
    "content": "来月は家族で温泉旅行へ行く",
    "importance": 5
}
```

レスポンス例（`201 Created`）:

```json
{
    "item": {
        "kind": "shared",
        "id": "<uuid>",
        "category": "event",
        "content": "来月は家族で温泉旅行へ行く",
        "importance": 5,
        "created_at": "2026-12-27T00:00:00.000Z",
        "updated_at": "2026-12-27T00:00:00.000Z"
    }
}
```

管理者の運用手順（ホスト上から `127.0.0.1:4111` へ問い合わせて誤記憶を確認・修正・削除する）:

```sh
# 1. キーワード検索で対象 ID を特定する
curl -sS -H "Authorization: Bearer <管理者トークン>" \
  "http://127.0.0.1:4111/api/sincro/family-memory/items?query=%E6%B8%A9%E6%B3%89&limit=20"

# 2. 内容を修正する（削除する場合は -X DELETE を指定）
curl -sS -X PATCH -H "Authorization: Bearer <管理者トークン>" -H "Content-Type: application/json" \
  -d '{"content":"来月は家族で箱根の温泉へ行く","importance":5}' \
  "http://127.0.0.1:4111/api/sincro/family-memory/items/<対象ID>"
```

## 運用ログ

PinoのJSONLを使い、認証済みstream要求のmemory.threadからsession_idを対応付ける。本文はTextProcessorを主記録元とし、任意の要求・例外全文は記録しない。MCPはサーバーID・ツール名・開始・結果・所要時間を残し、未設定も明示する。配布起動はstart.mjsを経由する。
内容切替と互換性は[ログ基盤](../../infrastructure/logging.md#rtcagentserverllm)を参照する。

モデルの製品フックで `llm_request`の開始・成功・失敗・取消を記録する。既存の検索条件を保つため接続先によらず `peer=llama_server` とする。HTTP 401・403 は `permission_denied`、429 は `rate_limited`、503 は `http_503` とする。接続失敗や時間切れも既知の型・コードで分類し、モデルの例外とエラー通知から URL・認証情報・応答の自由文を除く。実際の履歴ストアの読取・書込入口には `memory_operation`を付け、処理の再試行やDB接続は増やさない。家族キャラクターの同期記憶注入では `family_memory_inject`（検証済み `speaker_id`・`injected_count`・`estimated_tokens`・`duration_ms`・成否）と確定キュー追記の `family_memory_queue`、非同期記憶統合では `family_memory_consolidate`（`processed_count`・`added_count`・`updated_count`・`deleted_count`・`retry_count`・`uses_dedicated_llm`・`outcome`・`reason`・`duration_ms`）、管理者メンテナンス API では `family_memory_admin`（`actor_user_id`・`action`・`target_kind`・検証済み `target_id`・`outcome`・`status_code`・`duration_ms`）を記録する。いずれも記憶本文・会話本文・メンバー表示名・検索語・認証トークン・会話用および記憶統合用 LLM の API キーや URL は出力しない。Python由来のthreadだけ会話IDと対応付け、Studioの任意名称は転用しない。MCP発見・実行も固定の原因分類を加え、入力や外部応答を記録しない。

AgentServerの失敗は最大4段の`cause`から既知原因を選び、認識した`exception_type`、既知の`error_code`、整数100〜599の`http_status`を添える。未知の型・コードは`unknown`とし、親・子ロガーとlibSQL内部ログでも同じ値の選別を行う。要求を終えるLLM・MCPツール・保存の失敗はerror、会話を継続できるMCP発見失敗はwarn、取消と成功はinfoとする。再試行と外部へ返す例外の契約は変えない。

採用版のlibSQL内部処理は注入できない `ConsoleLogger`を生成するため、公開クラスのログメソッドを固定イベントへの転送に差し替える。内部例外の文字列化による本文・資格情報の流出を防ぐ境界であり、専用の操作診断は別に残す。製品が内部ロガーの注入に対応した時点で差し替えを解消する。

## 発話取消と投機的LLM生成の履歴保護

HTTPストリームの会話メッセージ保存は正常終端（`finish` かつ `stepResult` 存在時は `reason="stop"`・`isContinued !== true`）まで保留し、切断・失敗した生成のメッセージは破棄する。同一threadの後続要求は先行要求の終了を待つ。

投機的LLM生成（オプトイン・既定無効）では、`POST /api/agents/:agentId/stream` に HTTP ヘッダー `X-Sincro-Speculative-Id: <session_id>:<attempt_id>`（英数字・`:`・`-`・`_` の 1〜128 文字、`<session_id>:` 接頭辞一致必須）を付与する。SimpleAuth 認証確認後にヘッダーと `memory.thread`（`sincromisor:<session_id>`）の整合を検証し、不正値は HTTP 400 で拒否する。

- 投機ストリームが正常終端した時点で未採用なら、DB へ書き込まずプロセス内の有界ステージング領域（thread あたり最大 1 件・総数上限 256 件・TTL 60 秒）へ保留する。同一 thread に次の要求が到着した時点で未コミットのステージングは自動破棄する。
- SimpleAuth 保護下の `POST /api/sincro/speculative/commit`（`{session_id, speculative_id}`）は、進行中ストリームなら `threads` ロックを待たず正常終端時コミットを予約（`{committed: true, pending: true}`）、完了済みステージングなら原子的に取り出して `threads` 直列化内で 1 回だけ DB 保存（`{committed: true, pending: false}`）する。`POST /api/sincro/speculative/discard` は進行中予約またはステージングを冪等に破棄する。
- MCP ツールを公開している環境では投機生成中にツールが先行実行され得るため、副作用のあるツールと併用する場合は既定の無効（`SINCRO_PREEMPTIVE_LLM_ENABLED=false`）を維持する。

通信の破壊的変更は[音声パイプライン契約](../../contracts/audio-pipeline-websocket.md)を参照する。
