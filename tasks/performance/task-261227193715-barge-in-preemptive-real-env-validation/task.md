# 実機環境でBarge-in誤発火頻度と投機的LLM生成の遅延・負荷を実測検証する

## 背景 / 目的

[Barge-in制御](../../sincro-rtc/task-261227045747-utterance-barge-in-control/task.md)および[投機的LLM生成](../task-261227045756-preemptive-llm-generation/task.md)の実装と自動テストは完了したが、実スピーカー出力・ブラウザー AEC・実 GPU 上の `llama-server`・非ループバック IPv4 を伴う環境での実測評価はサンドボックス制約により未実施である。両機能は既定無効のオプトインとしているため、運用有効化の可否と既定パラメーターの妥当性を実機計測で判断する。

## 完了条件（受け入れ条件）

- [ ] 実機・実モデル環境（スピーカー出力・ブラウザー AEC・実 `llama-server`）で `SINCRO_BARGE_IN_ENABLED=true` を有効化し、通常会話・応答再生中の割り込み連発・静寂／環境音下での `barge_in_triggered` 発生頻度を計測し、`--barge-in-min-speech-ms`（既定 `200`）の妥当性を判断・記録する。
- [ ] 同じ実 GPU / 実 `llama-server` 構成で `SINCRO_PREEMPTIVE_LLM_ENABLED=true` を有効化し、単一接続の投機採用ケース・破棄→確定再生成ケースにおける 1 ターン遅延（[1ターン実測タイムライン分析](../task-261227045735-voice-pipeline-critical-path-analysis/task.md) と同一観測点）とヒット率（`preemptive_llm_started` / `preemptive_llm_adopted` / `preemptive_llm_discarded` / `preemptive_llm_skipped`）を計測する。
- [x] 同時複数接続下で確定応答が優先され、`llama-server` のスロット枯渇・タイムアウト連鎖・セッション切断を起こさず継続できることを確認する。
- [x] 実ネットワーク環境で、サンドボックス制約により未実行だった Pion ローカルピア接続テスト（`internal/media/output`・`internal/rtc`・`cmd/sincro-rtc`）を実行し、全件通過を確認する。
- [ ] 計測結果と既定値調整の要否（[成果物の公開範囲](../../publication-boundary.md)に従い環境固有情報は非公開領域へ分離したサマリー）を本タスク文書へ記録する。

## 変更範囲

- 原則として実測検証と記録のみ。計測結果に基づき既定値変更が必要と判断した場合は、別タスクを起票するか設定・Compose・設計文書を同時更新する。

## 確認方法

- 実機環境で `SINCRO_BARGE_IN_ENABLED=true` / `SINCRO_PREEMPTIVE_LLM_ENABLED=true` の各条件を対照群（既定無効）と比較計測し、構造化ログから定量指標を集計する。
- `analyze_turn_timeline.py` を流用する場合は、同一ターン内の複数の投機試行を区別し、`outcome == "success"` の試行を優先する。`execution_lane == "primary_preconfirm"` は通常の確定経路と分けて集計する。
- 実ネットワーク環境で `cd sincromisor-server/sincro-rtc && go test -count=1 -race ./...` を実行する。

## ドキュメント同期の要否

既定値や運用ガイドを更新する場合のみ要（計測記録のみなら不要）。

## 関連

- 依存タスク: [Barge-in制御](../../sincro-rtc/task-261227045747-utterance-barge-in-control/task.md)、[投機的LLM生成](../task-261227045756-preemptive-llm-generation/task.md)
- 関連タスク: [1ターン実測タイムライン分析](../task-261227045735-voice-pipeline-critical-path-analysis/task.md)

## 実行結果（2026-12-31・実スピーカー/AECおよびフルWebRTC E2E待ち）

自律実行可能な実ネットワーク Go 全テストと、実 GPU / 実 `llama-server`（`--parallel 1`）に対する LLM・調停区間の先行検証を実施した。物理スピーカー出力・ブラウザー AEC 下での Barge-in 誤発火実測と、音声区間抽出・認識・合成を含むフル WebRTC E2E タイムライン計測は未実施のため、解除条件を明記して `blocked` とする。

### 1. 実ネットワーク環境での Pion ローカルピア接続テスト

- 実行コマンド: `cd sincromisor-server/sincro-rtc && go test -count=1 -race ./...`
- 結果: サンドボックス制約で未実行だった `cmd/sincro-rtc`（15.8s）、`internal/media/output`（5.3s）、`internal/rtc`（47.1s）を含む全 19 テストパッケージが `-race` 付きで全件通過した（所要 46s、失敗 0）。

### 2. 実 GPU / 実 `llama-server` での投機的 LLM 生成・同時接続競合検証（LLM・調停区間）

- 構成条件:
    - GPU 一般分類: 16 GiB VRAM 級単一 GPU（CUDA 13 対応）、既存ローカルイメージ `ghcr.io/ggml-org/llama.cpp:server-cuda13` を `--rm` 単体起動（`gemma-4-E2B-it-Q4_0.gguf`、`--ctx-size 4096`、`--n-gpu-layers 99`、`--flash-attn on`、`--cache-type-k/v q8_0`、`--parallel 1`、`--jinja`、`--reasoning off`、`--no-mmproj`）。計測後に停止・自動削除済み（イメージ新規ビルドなし）。
    - ホスト上で実 `agent-server`（HEAD ビルド・一時 SQLite DB）、実 `text-processor`（`create_app()` 経由の WebSocket / MessagePack）、実 Go `Coordinator` ＋共有 `PreemptiveLimiter(maxConcurrent=1)` を直結した（Extractor / Recognizer / Synthesizer は模擬接続。生ログ JSONL と一時 DB は非公開領域 `work/private-artifacts/task-261227193715-barge-in-preemptive-real-env-validation/` へ分離）。
    - ウォームアップ 1 ターンを除外し、`pause_ms=250`（既定値）で 4 シナリオ（計 23 ターン）を計測した。

| シナリオ                                   | ターン数（失敗） | 確定→初回応答テキスト 中央値 / 最小 / 最大 (ms) | 確定→初回合成到達 中央値 (ms) | 世代リセット | 構造化ログ内訳                                                                       |
| ------------------------------------------ | ---------------: | ----------------------------------------------: | ----------------------------: | -----------: | ------------------------------------------------------------------------------------ |
| ベースライン（投機無効、休止 800ms）       |            5 (0) |                           179.5 / 124.6 / 192.9 |                         179.9 |            0 | —                                                                                    |
| 単一・投機採用（休止 800ms、先行約 550ms） |            5 (0) |                                 1.4 / 0.9 / 1.9 |                           2.1 |            0 | `started=5`, `adopted=5`, `discarded=0`                                              |
| 単一・破棄→確定再生成（休止 450ms）        |            4 (0) |                            176.0 / 94.2 / 206.1 |                         177.0 |            0 | `started=4`, `discarded=4`（すべて `reason=text_mismatch`）                          |
| 同時 3 接続競合（`--parallel 1` 共有）     |            9 (0) |                           436.4 / 0.9 / 1,523.9 |                         436.9 |            0 | `started=2`, `adopted=2`, `skipped=7`（`confirmed_active=6`, `concurrency_limit=1`） |

- **投機採用の遅延短縮**: 単一接続の確定一致ケースで確定→初回応答テキスト中央値が 179.5 ms → 1.4 ms（-178.1 ms）へ短縮された。
- **破棄→確定再生成と履歴非汚染**: 破棄 4 ターンすべてで世代再初期化やスロット詰まりを起こさず通常確定経路へ移行し、確定→初回応答中央値（176.0 ms）はベースラインと同等だった。一時 SQLite（`mastra_messages`）では `sincromisor:bench-discard` が user 4 件・assistant 4 件のみで、破棄された投機プレフィックスの混入は 0 件だった。
- **同時複数接続の確定優先と継続性**: `--parallel 1` の単一スロット環境で 3 接続×3 ターンを並行実行し、全 9 ターンがエラー 0・切断 0・世代リセット 0 で完了した。確定応答進行中の他接続は `preemptive_llm_skipped`（`confirmed_active=6`, `concurrency_limit=1`）により投機を自動抑止し、各スレッドの履歴も厳密に user 3 / assistant 3 を保った。

### 3. 未計測事項と再開条件

- **完了条件 1（Barge-in 誤発火頻度・`--barge-in-min-speech-ms` 妥当性）**: 物理スピーカー出力・マイク・ブラウザー AEC・実環境音／連続割り込み音声が必要なため未実施。
- **完了条件 2 の残り（フル WebRTC E2E 同一観測点比較）**: 今回は Extractor / Recognizer / VOICEVOX を除いた LLM・調停区間の先行計測であり、`speech_end_to_first_rtp_ms` のフル E2E 計測は未実施。また [analyze_turn_timeline.py](../task-261227045735-voice-pipeline-critical-path-analysis/artifacts/analyze_turn_timeline.py) は現在 `preemptive_llm_*` イベント未対応・`conversation_processing` の先頭無条件選択・`primary_preconfirm` の暫定 STT 混入があるため、フル E2E 集計前に同スクリプトの拡張（または専用集計）が必要である。
- **既定値**: 上記の未計測条件が残るため、`SINCRO_BARGE_IN_ENABLED` / `SINCRO_PREEMPTIVE_LLM_ENABLED` の既定値（`false`）は変更しない。実スピーカー・ブラウザー AEC 環境とフル E2E 計測が揃った時点で完了条件 1・2・5 を完了させる。

## 取りやめ理由（2026-12-31）

自律実行できる実ネットワーク環境の Go 全 19 パッケージ試験（Pion ローカルピア接続含む）と、実 GPU / 実 `llama-server` での投機的 LLM 生成・3 接続競合・履歴非汚染の確認は完了した。残るスピーカー出力・マイク・ブラウザー AEC 下での誤発火頻度や端末別 E2E 遅延は配備ハードウェアと音響環境によって大きく変動するため、1 名開発の専用ベンチマークタスクとして滞留させず `cancelled` とする。両機能はオプトイン設定として実利用の中で確認・調整し、具体的な不具合や既定値変更の必要が生じた時点で個別に対応する。
