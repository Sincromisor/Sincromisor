# 資源上限とオプトイン制御を備えた投機的LLM生成を導入する

## 背景 / 目的

音声パイプラインでは、発話終了からターン確定（Smart Turn 完了判定）までに数百ミリ秒の待機が生じる一方、STT の暫定認識テキストはターン確定より先に到着する。先行タスクでターン確定待機や確定時 STT テールを短縮しても、LLM の応答生成がクリティカルパス上に残る場合、ターン確定を待ってから LLM を呼び出す直列構成のままではさらなる遅延短縮に限界がある。

LiveKit Agents の Preemptive Generation と同様に、休止検出時点の暫定認識から LLM 応答を先行生成し、ターン確定と同時に TTS へ流すことで待機時間を並列処理へ充てられる。ただし、ユーザーが発話を継続した場合は先行生成を破棄してやり直す必要があり、**GPU 資源が限られる環境で無制限に投機的生成を行うと、`llama-server` の生成スロット枯渇・KV キャッシュ／VRAM 圧迫・本命の確定応答の待機遅延やタイムアウト連鎖を引き起こす危険がある**。本タスクでは、GPU 資源制約下のサービス継続を最優先とした安全設計のもとで投機的 LLM 生成を導入する。

## 確定仕様（契約・所有権・同期境界・資源保護・観測点）

### 1. 設定とオプトイン制御

既定無効（オプトイン）とし、`sincro-rtc` の起動設定・`examples/compose.env`・`compose/sincro-rtc.yml`・設計文書を同時更新する。

- `SINCRO_PREEMPTIVE_LLM_ENABLED` / `--preemptive-llm-enabled`: 既定 `false`（`"true"` / `"false"` のみ厳格検証）。`chat` モードでのみ有効（`sincro`・診断モードでは発火しない）。
- `SINCRO_PREEMPTIVE_LLM_MAX_CONCURRENT` / `--preemptive-llm-max-concurrent`: プロセス全体の同時投機数上限。既定 `1`（範囲 `1..16`）。
- `SINCRO_PREEMPTIVE_LLM_PAUSE_MS` / `--preemptive-llm-pause-ms`: 暫定認識到着後に新規抽出差分がない休止期間として投機を開始する待機時間（ms）。既定 `250`（範囲 `50..2000`）。

### 2. WebSocket / MessagePack 契約と HTTP 契約（破壊的変更）

- **Go ↔ `TextProcessor` WebSocket（`/api/v1/TextProcessor/{talk_mode}`）**:
    - 投機的生成要求は既存の `TextProcessorRequest` を `confirmed=false`・新規 `attempt_id` で送信する（既存モデルのフィールド追加なし）。`TextProcessorResult.Raw` の `VoiceSynthesizer` への無改変転送も維持する（`VoiceSynthesizer` は `confirmed` に依存せず `voice_text` を合成する）。
    - Go → `TextProcessor` へ確定採用制御フレーム `PipelineCommitControl`（`control: "commit"`, `session_id`, `speech_id`, `attempt_id`）を追加する。
    - `TextProcessor` → Go へ投機失敗通知フレーム `PipelineSpeculativeFailed`（`control: "speculative_failed"`, `session_id`, `speech_id`, `attempt_id`, `reason`［`timeout` / `remote_error` / `remote_abort` / `invalid_stream` / `unexpected_eof` / `failed`］）を追加する。投機要求の失敗時は WebSocket 接続を維持し、Go は世代再初期化せず確定時の通常経路へフォールバックする。
    - `sincro-models`・`sincro-rtc`・`text-processor`・双方向互換性固定データ（`generate_fixtures.py` / `generate_go_payloads.go`）を同一タスクで同期する。
- **`TextProcessor` ↔ `AgentServer` HTTP 契約**:
    - 投機的生成時は既存の `POST /api/agents/:agentId/stream` に HTTP ヘッダー `X-Sincro-Speculative-Id: <session_id>:<attempt_id>`（英数字・`:`・`-`・`_` の 1〜128 文字、不正値は HTTP 400）を付与する。通常確定要求（ヘッダーなし）は既存どおり動作する。
    - `streamMemory.ts` は `X-Sincro-Speculative-Id` 付き要求の保存メッセージを DB へ即コミットせず、正常終端時にプロセス内有界ステージング（thread あたり最大 1 件・総数上限 256 件・TTL 60 秒）へ保留する。切断・エラー・同一 thread への次要求到着時は未コミットのステージングを自動破棄する。
    - SimpleAuth 保護下の `POST /api/sincro/speculative/commit`（`{session_id, speculative_id}`）で、進行中なら正常終端時コミットを予約（`promoteToCommit`）、完了済みステージングなら 1 回だけ DB コミットする。`POST /api/sincro/speculative/discard` で明示破棄する（いずれも冪等）。

### 3. Go 調停器の資源保護・状態遷移・履歴整合

- プロセス共有の `PreemptiveLimiter` を `rtc.Manager` が所有して全 `Coordinator` へ注入し、以下を強制する。
    - **確定応答の最優先**: プロセス内で確定応答（`confirmed=true`）が 1 件でも生成中なら新規投機を自動スキップ（`reason="confirmed_active"`）。
    - **同時上限**: 接続あたり同時 1 試行・発話あたり最大 1 回、プロセス全体で `MaxConcurrent` 上限超過時は自動スキップ（`reason="concurrency_limit"`）。
    - **連続失敗・キャンセル過多時の自動クールダウン**: 投機の失敗・キャンセルが連続 3 回に達したら一時クールダウン（既定 30 秒、確定応答の正常完了または投機採用で早期解除）へ入り自動スキップ（`reason="cooldown"`）。
- 投機要求の `History` は確定時と同一形状（確定済み履歴 + 当該ユーザーメッセージ）とし、採用前は `text_ch`・`c.history`・`VoiceSynthesizer` へ一切送出せず `Coordinator` 内の有界保留バッファ（最大 64 チャンク、超過時は投機破棄して通常フォールバック）へ保持する。
- 休止中の発話継続（新 `ExtractorResult` 到着）または確定テキスト不一致（辞書補正・再デコード含む厳密比較）時は、発話単位キャンセル機構（`attempt_id` 指定、`reason="superseded"`）で破棄し、確定テキストで通常経路へ遷移する。投機試行には安全タイムアウト（15 秒）を設け、タイムアウト・失敗時も世代再初期化せず通常経路へフォールバックする。
- 確定テキストが厳密一致した場合は `PipelineCommitControl` を送信し、保留バッファの全応答を順序どおり `text_ch` / `c.history` / `VoiceSynthesizer` へ即時解放する。

### 4. 観測点（本文なし構造化ログ）

Go `Coordinator` が以下の固定イベントを `INFO` で記録し、[logging.md](../../../documents/design/infrastructure/logging.md) へ同期する（本文・音声は含めない）。

- `preemptive_llm_started`（`session_id`, `generation`, `speech_id`, `attempt_id`, `count`, `active_speculative`）
- `preemptive_llm_adopted`（`session_id`, `generation`, `speech_id`, `attempt_id`, `buffered_chunks`, `completed_before_confirm`, `count`）
- `preemptive_llm_discarded`（`session_id`, `generation`, `speech_id`, `attempt_id`, `reason`［`speech_continued` / `text_mismatch` / `failed` / `timeout` / `barge_in` / `reset`］, `count`）
- `preemptive_llm_skipped`（`session_id`, `generation`, `speech_id`, `reason`［`concurrency_limit` / `confirmed_active` / `cooldown` / `already_attempted`］, `count`）

## 完了条件（受け入れ条件）

- [x] 休止検出時点（未確定）の認識テキストから LLM 生成を先行開始し、その出力をターン確定まで保留（TTS 送出および確定チャット履歴への反映を待機）する投機的 LLM 生成を実装する。
    - ターン確定時に認識テキストが先行入力と一致していれば、進行中または完了済みの先行応答をそのまま採用して即座に TTS へ流す。
    - 発話継続や確定テキストの変化（辞書補正による変化を含む）が生じた場合は、先行試行を[発話単位キャンセル機構](../../sincro-rtc/task-261227045741-utterance-cancel-contract-and-control/task.md)で破棄し、確定テキストで通常の応答生成へ切り替える。
- [x] **GPU 資源制約環境での安定稼働（サービス継続）**を担保する以下の保護機構を必須実装する。
    - **既定無効（オプトイン）**: 環境変数・設定フラグで明示的に有効化しない限り動作せず、GPU 余裕のない環境では従来経路のまま安定動作すること。設定は `examples/compose.env`、Compose、設定クラス、設計文書へ同期する。
    - **同時実行上限と過負荷時自動スキップ**: 接続あたり同時 1 試行、およびプロセス全体での同時投機数上限を設け、上限到達時・進行中の確定応答待機時・直近のキャンセル／失敗過多時には投機的生成を自動でスキップし、確定応答を常に最優先してサービスを継続すること。
    - **安全なフォールバック**: 投機的生成がタイムアウト・エラー・スキップ・キャンセルされても、セッション切断や世代再初期化を起こさず、確定認識に基づく通常経路へ確実にフォールバックすること。
- [x] **Mastra Memory（会話履歴）の汚染防止**: 破棄・キャンセルされた投機的試行の入力・途中出力が Mastra の thread 履歴（`sincromisor:${session_id}`）へ混入しない仕組み（例: 確定採用時のみ履歴へ永続化する経路、または投機時と確定時の整合制御）を実装し、結合テストで検証する。
- [x] **ヒット率と無駄打ちコストの観測**: 投機的生成の開始回数、採用（再生へ到達）回数、破棄（発話継続／テキスト不一致）回数、過負荷スキップ回数を本文なしで構造化ログへ記録し、運用時にヒット率と GPU 負荷の妥当性を判断できるようにする。
- [x] [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[logging.md](../../../documents/design/infrastructure/logging.md) を同期する。

## 設計判断

- 複数サービス（Go 調停器・TextProcessor・AgentServer）の状態機械と会話履歴整合に関わる高リスク変更のため、専用ワークツリーと独立レビュー（`task-reviewer`）・独立評価（`impl-evaluator`）を適用する。
- 本タスクでは投機的実行の対象を LLM 生成に限定し、投機的 TTS（`preemptive_tts`）は含めない。LLM 先行生成だけでターン確定前に先頭句が揃うことが実測確認できた場合に限り、別タスクとして検討する。
- 確定時の固有名詞辞書補正や再デコードでテキストが変わった場合は「不一致」として安全に破棄し、誤認識のままの応答を再生しない。

## スコープ境界

- 対象: `sincro-rtc`（投機的生成の起動・上限管理・一致判定・採用/破棄制御）、`text-processor`、`agent-server`（未確定試行で Memory を汚染しない API または実行経路）、設定・Compose、単体・結合テスト、設計文書同期。
- 今回行わないこと: 投機的 TTS（`preemptive_tts`）、外部クラウド LLM API 対応、モデルの変更。

## 実装方針

- Go 調停器にプロセス共有の投機的生成セマフォ（同時上限）と、休止中の暫定認識から先行試行を 1 回だけ発行する制御を追加する。
- 確定認識の到着時に、先行試行の入力テキストと確定テキストを厳密比較し、一致なら保留バッファから即座に `text_ch` / TTS へ解放、不一致ならキャンセルして確定要求を送出する。
- `agent-server`（Mastra）と `text-processor` 間で、未確定の投機的試行が `memory.thread` へ途中書き込みを残さない境界を設計する（たとえば投機時は読み取り専用コンテキストまたは未永続化モードで生成し、確定採用後に履歴を確定する等、Mastra 1.x の仕様を確認して最小の安全方式を選ぶ）。

## テスト

- 単体テスト:
    - Go: `go test -race ./internal/pipeline/...`（機能無効時の不発、テキスト一致時の即時採用、テキスト不一致・発話継続時の破棄と通常フォールバック、同時上限超過時の自動スキップ、エラー時のサービス継続）。
    - Python (`text-processor`) / TypeScript (`agent-server`): 投機的キャンセル時のスロット停止、履歴非汚染、ヒット率ログ出力の検証。
- 結合テスト:
    - 実際の `sincro-rtc` → `text-processor` → `agent-server` / `llama-server` 経路で、投機採用ケースと破棄→確定再生成ケースを実行し、会話履歴の整合・遅延短縮効果・同時接続時のサービス継続を確認する。
- `npm run tasks:check:structure`、`npm run infra:test:compose`、全体ゲート（高リスク変更のため）。

## ドキュメント同期の要否

要。設定・通信契約・履歴管理・運用ログが変化するため、[sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[logging.md](../../../documents/design/infrastructure/logging.md) を同期する。

## 関連

- 依存タスク: [発話終端待機最適化](../../backend/task-261227045741-extractor-turn-wait-optimization/task.md)、[発話単位キャンセル機構](../../sincro-rtc/task-261227045741-utterance-cancel-contract-and-control/task.md)
- 関連タスク: [1ターン実測タイムライン分析](../task-261227045735-voice-pipeline-critical-path-analysis/task.md)

## 確認結果

- 仕様レビュー: Gemini Neon（`task-reviewer`）`APPROVED`（自律補完 7 件、[review.md](./review.md)）
- 独立評価: Gemini Neon（`impl-evaluator`）Attempt 2 `PASS`（ブランチ `codex/task-261227045756-preemptive-llm-generation`、`8f2ea728b` + `9f8fed002`、[eval.md](./eval.md)）
- Go: `gofmt -l .`・`go vet ./...`・`go test -count=1 -race ./internal/config/... ./internal/pipeline/... ./internal/rtc/datachannel/... ./internal/rtc/network/...`（全 7 パッケージ PASS、実 WebSocket 結合テスト含む）
- Python: `ruff check`（変更ファイル）・`ty check`・`pytest sincromisor-server/sincro-models/tests sincromisor-server/text-processor/tests sincromisor-server/voice-synthesizer/tests`（312 passed, 1 skipped）・`generate_fixtures.py --check`（PASS）
- AgentServer: `npm --prefix sincromisor-server/agent-server test`（14 passed）・`tsc --noEmit`（PASS）
- 横断・ゲート: `npm run tasks:check:structure`（warnings=0, failures=0）・`npm run infra:test:compose`（16 passed）・`npm run check:md`（PASS）・`npm run gate`（lint / build / test 194 passed / 1086 passed）
- コメント点検: PASS（変更・新規追加した本番コードおよび理解に直接必要な範囲を `documents/rules/source-comments.md` で点検し、独立評価でも適合を確認）
- 未実行（環境制約）: 実 GPU・実 `llama-server` 構成での実機結合測定（遅延短縮・同時接続継続性）および非ループバック IPv4 ホスト候補を要する Pion ローカル peer テスト
