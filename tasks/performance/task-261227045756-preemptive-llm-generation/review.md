# レビュー: task-261227045756-preemptive-llm-generation

## 判定

APPROVED

## 理由・申し送り

- 現行コード（`sincro-rtc`・`text-processor`・`agent-server`・`voice-synthesizer`・`sincro-models`・`speech-extractor`）および設計契約と照合した結果、確定仕様の全体構成・契約変更・資源保護・観測点は安全に実装・検証できる水準に達している。
- 確認済み整合点:
    - `TextProcessorRequest`（`confirmed=false`・新規 `attempt_id`）の再利用は、Go の `conversation.validateProcessor`（`request.Confirmed == value.Confirmed` 照合・`SequenceID` キー衝突なし）および `publishProcessor`（`Output.Confirmed` に `value.EndOfResponse` を使用）とそのまま整合する。
    - `TextProcessorResult.Raw` の無改変転送について、`client.Synthesizer.SendResult` と `VoiceSynthesizerWorker.py` のいずれも `confirmed` を参照せず `voice_text`・`speech_id`・`attempt_id` のみで動作するため、採用後に保留バッファを順次送出すれば連番・8 枠・取消契約と完全に整合する。
    - `SpeechExtractor` の `TurnState.feed` は発話中のみ 200ms 間隔で `confirmed=false` を出力し、休止中は出力せず、確定時のみ `confirmed=true` を出力するため、休止待機タイマーと発話継続検知の前提が成立する。
    - `sincro-rtc` の設定追加（`--preemptive-llm-*` / `SINCRO_PREEMPTIVE_LLM_*`）は既存の `BargeIn` / `ExtractorSilence` の厳格検証・環境変数補完・`compose/sincro-rtc.yml`・`examples/compose.env` パターンと一致する。
    - `tasks/publication-boundary.md`、`documents/rules/coding-md.md`、`documents/rules/source-comments.md` に対する違反やリンク切れはない。
- 実装・評価時の申し送り:
    - 高リスク変更であり、非同期境界・履歴整合・スロット回収に微妙なレース条件が潜みやすいため、下記「自律補完」の 7 項目を必須の実装条件・単体／結合テスト観点として反映すること。
    - 変更理解範囲（特に `Coordinator` のロック順序・単一ワーカー不変条件、`PreemptiveLimiter` のリース生存期間、`TextProcessor` の昇格・直列化、`streamMemory.ts` のステージング境界）は `documents/rules/source-comments.md` に沿って意図と不変条件を近接コメントで明示すること。

## 自律補完

以下の 7 項目は現在の確定仕様の範囲内で安全性を完結させるための補完（`AUTO_FIX`）とする。

1. **Mastra Memory の `commit` / `discard` と `stream` 間の到達・順序レース防止（`text-processor` / `agent-server`）**
    - 根拠: Go が投機要求の直後に確定一致して `PipelineCommitControl` を送ると、`POST /stream` が `AgentServer` の middleware に到達する前に `POST /commit` が先着して no-op になり、後着した投機応答がステージングに残留して履歴が欠落する恐れがある。また、完了済み投機への `POST /commit` が次発話の `POST /stream` に追い越されると、次要求到着時の自動破棄で採用済み履歴が消滅する。さらに `X-Sincro-Speculative-Id` 付き要求が `sessionId` 抽出失敗で `guardMemory` を素通りすると DB へ即コミットされる抜け穴が生じる。
    - 補完内容:
        - `TextProcessor` でキュー内未開始の投機要求に `PipelineCommitControl` が届いた場合は、その要求を通常確定要求（`X-Sincro-Speculative-Id` なし）へ昇格して実行する。
        - `TextProcessor` で実行中の投機要求に `PipelineCommitControl` が届いた場合は、`AgentServer` から HTTP 200 レスポンスヘッダーを受信済み（＝`streamMemory.ts` が `inFlight` 登録済み）になってから `POST /api/sincro/speculative/commit` を送信する。
        - `TextProcessor` で完了済みの未コミット投機に対し、`PipelineCommitControl` 受信時は `POST /commit`、`PipelineCancelControl` 受信時は `POST /discard` を呼び出し、`__process_requests` は次の `TextProcessorRequest` 処理開始前に未完了の `commit` / `discard` HTTP 呼び出しの完了を `await` して順序を直列化する。
        - `AgentServer` の `POST /api/sincro/speculative/commit` は、進行中対象なら `threads` ロックを待たず `promoteToCommit` フラグ変更のみで即 HTTP 200 を返し、完了済みステージングなら対象をステージングから原子的に取り出した上で `threads` 直列化チェーン内で `save({ messages })` を完了させる。
        - `AgentServer` は SimpleAuth 認証確認後に `X-Sincro-Speculative-Id`（および `commit` / `discard` の `session_id` / `speculative_id`）を検証する。未認証は HTTP 401、ヘッダー付与時に `memory.thread` が `sincromisor:<session_id>` 形式でない場合または `speculative_id` の接頭辞 `<session_id>:` 不一致・形式不正は HTTP 400 で拒否し、`guardMemory` 素通りによる即コミットを防ぐ。
        - `streamMemory.ts` の正常終端判定では、`event.payload?.stepResult` が存在する場合に `reason === "stop" && isContinued !== true` のみ正常完了とみなす。

2. **Go `Coordinator` の単一ワーカー不変条件・採用フラッシュ一元化・フレーム順序保持**
    - 根拠: 現行の `Coordinator` は `work.attemptID` 更新を `recognizerLoop`、`synth.SendResult` と `work.synthesisSent++` を `processorLoop` の単一ワーカーに限定している。別 goroutine のタイマーから投機送信したり、`recognizerLoop` から直接保留バッファを TTS へ送出したりすると、データ競合・チャンク順序逆転・`recognizerLoop` の 8 枠ブロックが起きる。また `ProcessorResult` と `PipelineSpeculativeFailed` を別チャネルの `select` で読むと受信順序が逆転し得る。
    - 補完内容:
        - 休止待機タイマーと投機安全タイムアウト（15 秒）は `recognizerLoop` の `select` 内で処理し、投機開始・`attemptID` 採番・確定一致判定・`SendCommit` を単一ループへ直列化する（共有状態の読み書きは `c.mu` 下で行う）。
        - 採用時の保留バッファ解放（`publishProcessor`、`prepareSynthesis`、`synth.SendResult`、`work.synthesisSent++`）は `processorLoop` 単一ワーカーに一元化し、採用時に専用通知チャネル（例: `speculativeAdoptReady`）で `processorLoop` を起床させて保留分を順序どおり出し切ってから後続チャンクを処理する。
        - Go `Processor` クライアントは `ProcessorResult` と `PipelineSpeculativeFailed` を単一の順序保持チャネル（または順序逆転しない受信構造）で `processorLoop` へ渡し、`PipelineSpeculativeFailed` の `session_id` 不一致や不正値は `EventDecodeFailed` として扱う。

3. **発話継続判定における `ExtractorResult.Confirmed` の分離と空文抑止**
    - 根拠: `SpeechExtractor` はターン確定時に `confirmed=true` の `ExtractorResult` を送る。これを「新 `ExtractorResult` 到着＝発話継続」と扱うと、ターン確定直前に投機が毎回破棄されてしまう。また空文・記号のみの暫定認識で投機すると無駄打ちになる。
    - 補完内容:
        - `extractorLoop` が発話継続として未採用投機を破棄（`reason="speech_continued"`）するのは `!value.Confirmed` の新規 `ExtractorResult` 到着時のみとする。`value.Confirmed == true` 到着時は、既に開始済みの投機を維持し、未開始の休止タイマーのみキャンセルする。
        - 暫定認識テキストの実質文字数が 0（`meaningfulRuneCount(message.Message) == 0`）の場合、および受信時点で既に新しい `ExtractorResult`（`latestExtractionSeq > value.SequenceID`）を受理済みの場合は、休止タイマーを予約しない。

4. **完了済み未採用投機のキャンセル伝播と `attempt_id` 指定必須化**
    - 根拠: 現行 `attempt.go` / `cancel.go` では `EndOfResponse=true` かつ `pending == 0` になると `work.known` から `work.recent` へ移動し、`DispatchCancel` が `op.active == false` で `Processor.SendCancel` をスキップする。このままだと `completed_before_confirm=true` で保留中の投機が発話継続やテキスト不一致で破棄されても `TextProcessor` へ通知されず、`AgentServer` の `POST /discard` が呼ばれない。
    - 補完内容:
        - 投機試行は採用または破棄されるまで `work.recent` へ退避させず（または完了済み未採用投機の破棄でも必ず `Processor.SendCancel` を送信する）、進行中・完了済みのいずれでも `PipelineCancelControl`（`attempt_id` 指定、`reason="superseded"`）を `TextProcessor` へ確実に届ける。
        - 未採用投機の破棄では必ず `attempt_id != nil` を指定し、同 `speech_id` で直後に送る確定要求への誤適用を防ぐ。

5. **採用後エラーおよび WebSocket 送信失敗時のフェイルセーフ（`text-processor` / `sincro-rtc`）**
    - 根拠: 投機採用後は既に `text_ch`・`VoiceSynthesizer` へ送出が始まっているため、その後に生成エラーが起きた場合に `PipelineSpeculativeFailed` で接続維持すると `c.history`・`confirmedActive`・出力状態が不整合になる。また WebSocket 送信失敗（`stage == "send"`）は接続自体が壊れており維持できない。
    - 補完内容:
        - `TextProcessorWorker` は `supports_speculative` により `MastraTextProcessorWorker`（`chat`）のみで `confirmed=false` を受理し、`conversation_input` ログの `confirmed` に `request.confirmed` を反映する。
        - `TextProcessor` が `PipelineSpeculativeFailed` を送って接続維持するのは、未コミット投機かつ生成段階（`stage == "generate"`）の失敗のみとする。`stage == "send"` の失敗および `commit` 昇格後の失敗は通常どおり接続終了とし、投機失敗捕捉時は `self.diagnostic.error` / `self.diagnostic.failure` をクリアして後続診断を汚染させない。
        - Go 側で採用済み `attempt_id` の `PipelineSpeculativeFailed` が競合着信した場合、および `SendCommit` が失敗した場合は `runtimeFailure` で世代再初期化へフォールバックする。

6. **`PreemptiveLimiter` の所有権・リース管理・ロック順序・時刻基準**
    - 根拠: 確定応答のキャンセル・送信失敗・世代再初期化・セッション終了・採用時の昇格でカウンタ解放漏れや二重解放が起きると、プロセス全体の投機が永久停止または上限超過する。
    - 補完内容:
        - `PreemptiveLimiter` は `sync.Once` 付きリース（`SpeculativeLease` / `ConfirmedLease`）でスロットを管理し、破棄・失敗・タイムアウト・キャンセル・`requestReset`・`Close` の全経路で確実に解放する。
        - 未完了投機の確定採用時は、同一ロック下で `activeSpeculative--` と `confirmedActive++` を原子的に遷移させる `PromoteToConfirmed()` を用い、同時に 15 秒の投機安全タイムアウトを停止する。
        - クールダウン判定は単調時計（テスト注入可能な `now func() time.Time`）を用い、30 秒満了後の初回取得時に `consecutiveFailures` を 0 へリセットする。スキップ判定順は `already_attempted` → `confirmed_active` → `cooldown` → `concurrency_limit` とする。
        - ロック順序は `s.outboundMu -> output/dispatcher -> pipeline.outputMu -> pipeline.mu -> limiter.mu` とし、`limiter.mu` 保持中は他ロック取得・I/O を行わない。

7. **保留バッファ上限超過（64 チャンク超過）時の `reason` 正規化**
    - 根拠: 確定仕様 §3 に 64 チャンク超過時の破棄・フォールバックがある一方、§4 の `preemptive_llm_discarded` の固定 `reason` 列挙には専用値がない。
    - 補完内容:
        - 64 チャンク超過時の破棄は `preemptive_llm_discarded` の `reason="failed"` へ正規化し、`attempt_id` 指定の `PipelineCancelControl`（`reason="superseded"`）で下流を停止して通常経路へフォールバックする。
