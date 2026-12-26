# sincro-rtcに初回合成チャンク受理から初回RTP送出までの遅延ログを追加する

## 背景 / 目的

音声パイプラインのクリティカルパスを特定するには、VoiceSynthesizer から初回 PCM チャンクを受信してから、Go 側の 300ms 初期再生バッファを満たして最初の有効音声 RTP フレームを送出するまでの待ち時間を観測できる必要がある。現状の `sincro-rtc` はチャンク受信時の段階ログ（`synthesizer_result_received`）を出す一方、再生開始（初回有効音声 RTP 送出）の時刻と待機内訳を記録しておらず、合成側の遅延と Go 再生キュー・初期バッファ待ちを切り分けられない。

本タスクでは、`sincro-rtc` に発話／合成要求単位の初回音声送出タイミングのログを追加し、後続の[1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)でサーバー内 E2E タイムラインを繋げられるようにする。

## 完了条件（受け入れ条件）

- [x] `sincro-rtc` の音声出力処理（`internal/media/output`）が、各合成要求（`speech_id` / `request_id`）について以下を単調時計で計測し、構造化ログ（JSONL）へ 1 回記録する。
    - 初回データ区間（`sequence=0`）の受理から、再生開始条件（300ms 蓄積または短音声の正常終端）を満たすまでの待機時間（ms）。
    - 初回データ区間の受理から、最初の有効音声 20ms RTP フレームをトラックへ書き出すまでの時間（ms）。
    - 先行発話の再生完了待ちによりキューで待機した時間（ms）がある場合は区別できること。
- [x] 無音フレーム、エコーモード、異常・世代変更で再生前に破棄された要求に対して誤って再生開始ログを出さない。
- [x] ログには `session_id`、`speech_id`、`request_id`、`generation` と経過時間（ms）のみを含め、本文・音声・モーラ内容を含めない。
- [x] 20ms 送信時計ループ（`output.Processor.Run`）で重いロック競合や余分なメモリ確保を起こさず、低スペック環境や下流 GPU の遅延・バックプレッシャー発生時でも既存の音声送出とサービス継続性を維持する。
- [x] 追加したログイベントと項目を [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md) と [logging.md](../../../documents/design/infrastructure/logging.md) へ同期する。

## 設計判断

- WebRTC / DataChannel および WebSocket / MessagePack の通信契約は変更しない。
- 20ms 送信時計のホットパスをブロックしないよう、ログ出力は初回送出の 1 回のみに限定し、フレームごとの連続ログ出力は行わない。
- 既存の `observability.Recorder` の固定語彙設計（高カーディナリティな ID を Prometheus ラベルへ入れない原則）を維持する。

## スコープ境界

- 対象: `sincromisor-server/sincro-rtc/internal/media/output/` および `internal/rtc/` の初回音声送出ログ追加、Go 単体テスト、設計文書同期。
- 今回行わないこと: 初期再生バッファ量（300ms）の変更、下流 Python サービスの変更、フロントエンドの計測追加、Prometheus ラベル設計の変更。

## 実装方針

- [stream.go](../../../sincromisor-server/sincro-rtc/internal/media/output/stream.go) と [clock.go](../../../sincromisor-server/sincro-rtc/internal/media/output/clock.go) の `streamSpeech` 状態に、初回チャンク受理時刻・再生可能化時刻・初回送出記録済みフラグを保持し、最初の有効音声フレーム送出時にコールバックまたは構造化ロガーで記録する。
- [outbound.go](../../../sincromisor-server/sincro-rtc/internal/rtc/outbound.go) から `session_id` と世代情報を引き継ぎ、世代切替・遅延中止（`dropped`）時は記録せずに破棄する。

## テスト

- `sincromisor-server/sincro-rtc` で `go test -race ./internal/media/output/... ./internal/rtc/...` を実行し、通常逐次到着・短音声終端・先行発話待ち・世代切替破棄の各ケースで期待どおり 1 回だけ（破棄時は 0 回）記録されることを確認する。
- `gofmt`、`go vet ./...`、`npm run tasks:check:structure` を確認する。

## ドキュメント同期の要否

要。運用ログの新規イベントと項目を [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md) と [logging.md](../../../documents/design/infrastructure/logging.md) へ同期する。

## 確認結果

- `sincromisor-server/sincro-rtc` で `gofmt -l .`（差分なし）、`go vet ./...`、`go test -race ./internal/media/output/... ./internal/rtc/...`（全パッケージ通過）を確認。
- `npm run tasks:check:structure` は `backend-structure: strict=7, warnings=0, failures=0` で通過。
- 変更した設計文書2ファイルおよびタスク文書は Prettier 検査と `tasks:fixlinks -- --check` を通過。
- コメント点検: PASS。独立評価（[eval.md](eval.md)）: PASS。
