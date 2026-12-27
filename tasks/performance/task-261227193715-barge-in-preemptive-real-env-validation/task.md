# 実機環境でBarge-in誤発火頻度と投機的LLM生成の遅延・負荷を実測検証する

## 背景 / 目的

[Barge-in制御](../../sincro-rtc/task-261227045747-utterance-barge-in-control/task.md)および[投機的LLM生成](../task-261227045756-preemptive-llm-generation/task.md)の実装と自動テストは完了したが、実スピーカー出力・ブラウザー AEC・実 GPU 上の `llama-server`・非ループバック IPv4 を伴う環境での実測評価はサンドボックス制約により未実施である。両機能は既定無効のオプトインとしているため、運用有効化の可否と既定パラメーターの妥当性を実機計測で判断する。

## 完了条件（受け入れ条件）

- [ ] 実機・実モデル環境（スピーカー出力・ブラウザー AEC・実 `llama-server`）で `SINCRO_BARGE_IN_ENABLED=true` を有効化し、通常会話・応答再生中の割り込み連発・静寂／環境音下での `barge_in_triggered` 発生頻度を計測し、`--barge-in-min-speech-ms`（既定 `200`）の妥当性を判断・記録する。
- [ ] 同じ実 GPU / 実 `llama-server` 構成で `SINCRO_PREEMPTIVE_LLM_ENABLED=true` を有効化し、単一接続の投機採用ケース・破棄→確定再生成ケースにおける 1 ターン遅延（[1ターン実測タイムライン分析](../task-261227045735-voice-pipeline-critical-path-analysis/task.md) と同一観測点）とヒット率（`preemptive_llm_started` / `preemptive_llm_adopted` / `preemptive_llm_discarded` / `preemptive_llm_skipped`）を計測する。
- [ ] 同時複数接続下で確定応答が優先され、`llama-server` のスロット枯渇・タイムアウト連鎖・セッション切断を起こさず継続できることを確認する。
- [ ] 実ネットワーク環境で、サンドボックス制約により未実行だった Pion ローカルピア接続テスト（`internal/media/output`・`internal/rtc`・`cmd/sincro-rtc`）を実行し、全件通過を確認する。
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
