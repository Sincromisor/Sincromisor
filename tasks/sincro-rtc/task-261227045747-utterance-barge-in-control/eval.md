# 評価: task-261227045747-utterance-barge-in-control

## 判定

PASS

## 根拠

### 受け入れ条件の充足

- **応答生成中・音声再生中の割り込み停止**: `chat` モードで新規ユーザー発話再開を検知した際、世代再初期化にフォールバックせず発話単位の取消機構（`RegisterCancel` / `DispatchCancel`、`output.Processor.CancelUtterance`、`datachannel.Dispatcher.CancelSpeech`）のみで進行中の LLM 生成・TTS 合成・再生キュー・未送信テロップを中断し、新規発話へ遷移することを確認した。
- **誤割り込み抑止条件**: `SpeechExtractor` の初回パケット（`PRE_ROLL` 最大 500ms を含む）を起点とし、2 パケット目以降の継続発話 PCM 累積量（`--barge-in-min-speech-ms`、既定 200ms）と有効文字数（暫定 2 文字以上／確定 1 文字以上）で抑止する条件が実装されており、`acceptExtraction` 内の同じ `c.mu` 下（`signalRecognition()` より前、失敗時はロールバック）で積算することで認識評価との競合も解消されている。
- **設定同期と安全な既定値**: `--barge-in-enabled` / `SINCRO_BARGE_IN_ENABLED`（既定 `false`、`true` / `false` の厳格検証）および `--barge-in-min-speech-ms` / `SINCRO_BARGE_IN_MIN_SPEECH_MS`（既定 `200`、範囲 `0..5000`）が `examples/compose.env`、`compose/sincro-rtc.yml`、`internal/config/`、`cmd/sincro-rtc/startup.go`、`sincro-rtc.md`、`compose.md` に同期されている。`sincro` および診断モードでは発火しない。
- **フロントエンド整合性**: `text_ch` に破壊的変更として `"type": "speech_cancelled"` 制御通知を追加し、型アサーションを使わない境界検証（`parseTextChannelPayload`）、`TalkManager.cancelSpeech` による現在モーラ即時終了と取消済み `speech_id` の遅着 `telop_ch`・`system` 更新遮断、`applySpeechCancelledToAiSpeech` による `lastUpdatedAtMs` クリア（`aiSpeechHoldMs` 残留防止）を確認した。既表示のチャット履歴および別 `speech_id` は維持される。
- **割り込み連発時の安定継続と並行処理安全性**:
    - `synthLoop` で `finishSynthesis` を `publishSynth` の後へ配置し、`NextText` / `NextSynth` から Session 適用完了までの `inFlightText` / `inFlightSynth` を `outputMu` 下で追跡（`AckText` / `AckSynth` およびリセット時クリア）することで、遷移隙間の割り込み取りこぼしがないことを確認した。
    - `bargeInHandler` が実際に 1 件以上中断した場合（`true` 返却時）のみ `hasTriggered` を確定し、アイドル状態の誤固定と同一発話の重複発火の両方を防いでいる。
    - `s.outboundMu` 保持中はローカル破棄・`speech_cancelled` 投入・`pipeline.RegisterCancel` のみを完結し、下流への WebSocket 送信（`DispatchCancel`）はロック解放後に実行する構成となっており、ロック取得順序の不変条件（`s.outboundMu -> output / dispatcher -> pipeline.outputMu -> pipeline.mu`）も一貫している。
- **文書同期・規約・コメント品質**: `sincro-rtc.md`、`frontend-rtc.md`、`compose.md`、`logging.md` が実装・契約・ログ項目と同期されており、`coding-md.md`、`coding-go.md`、`coding-ts.md`、`code-structure.md`、`source-comments.md` の基準を満たすことを確認した（`rtcTalkClient.ts` の未登録トラック停止理由コメントも復元済み）。

### 実行した確認

- Go 整形・静的検査（`cd sincromisor-server/sincro-rtc && gofmt -l . && go vet ./...`）: PASS
- Go テスト（`-race`）:
    - `internal/config`: PASS（`TestBargeInConfigDefaultsFlagsAndEnv` 含む全件）
    - `internal/pipeline`（配下含む）: PASS（`TestCoordinatorBargeIn*` で `Processor` / `Synthesizer` への `SendCancel` 直接送出と 4 回連続割り込み後の回復を検証）
    - `internal/rtc/datachannel`: PASS（`TestEnqueueSpeechCancelledSurvivesCancelSpeechAndActiveIDsTracked` 含む全件）
    - `internal/rtc/network`: PASS
    - `internal/rtc`: `TestSessionHandleBargeInStopsPlaybackNotifiesFrontendAndLogs`、`TestSessionHandleBargeInRapidInterruptsRecoverCleanly` を含む非 Pion ローカルピアテスト全件 PASS（ローカルピア接続テスト 12 件はサンドボックスの非ループバック IPv4 不在による環境制約のため対象外）
    - `internal/media/output`: `TestProcessorActiveSpeechIDsExcludesDroppedAndDeduplicates` を含む非 Pion ローカルピアテスト全件 PASS（ローカルピア接続テスト 2 件は同環境制約のため対象外）
    - `cmd/sincro-rtc`: ビルドおよび単体テスト通過（プロセス結合テスト 2 件は同環境制約のため対象外）
- フロントエンド型検査（`npm run typecheck`）: PASS
- フロントエンド Biome（変更 12 ファイル対象）: PASS
- フロントエンド単体テスト（`npm run test`）: PASS（194 ファイル 1086 件通過、2 ファイル 3 件スキップ）
- 構造検査（`npm run tasks:check:structure`）: PASS（`frontend-structure: warnings=2, failures=0`、`backend-structure: warnings=0, failures=0`）
- Compose テスト（`npm run infra:test:compose`）: PASS（16 件通過）
- Markdown 整形検査（変更 4 文書への `prettier --check`）: PASS

## 残課題

- 環境制約（対象外）: 非ループバック IPv4 アドレス不在のためサンドボックスで実行できなかった Pion ローカルピア接続・プロセス結合テスト（`internal/media/output` 2 件、`internal/rtc` 12 件、`cmd/sincro-rtc` 2 件）は、実ネットワーク環境で確認する。
- 推奨追加作業（別タスク候補）:
    - 実機・実モデル環境（スピーカー出力・ブラウザー AEC・実 `llama-server`）で `SINCRO_BARGE_IN_ENABLED=true` 下の `barge_in_triggered` 発生頻度と連続割り込み時のスロット解放・回復を実測し、必要に応じて `--barge-in-min-speech-ms` 既定値を見直す。
    - `Session` の `textOutputLoop` / `synthOutputLoop` と動作中 `Coordinator` を直結した（Pion 非依存の）結合テストを追加し、`NextSynth` 取得済み〜 `EnqueueChunk` 前の `in-flight` 状態に対する Barge-in 発火を自動検証対象に含める。
