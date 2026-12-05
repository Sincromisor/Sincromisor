# RTCのパイプライン接続結果をイベント名で検索できるようにする

## 背景と変更範囲

[RTCのJSONロガー](../../../sincromisor-server/sincro-rtc/cmd/sincro-rtc/logging.go)では `event` の既定値が `log` に固定されており、[接続試行と最終結果](../../../sincromisor-server/sincro-rtc/internal/pipeline/connect.go)は識別名を本文（`message`）と `stage` に出力している。接続障害の代表的な3イベントを、他サービスと同じ `event` キーで検索できるようにする。

対象はRTCのJSONロガーおよびパイプライン接続・中断の3イベントと設計文書に限定し、既存の通信契約や他のログ項目は変更しない。

## 完了条件

- [x] `pipeline_connect_failed`、`pipeline_connect_result`、および[接続の中断](../../../sincromisor-server/sincro-rtc/internal/pipeline/reset.go)の `pipeline_interrupted` について、それぞれの固定イベント名を `event` キーとして1行に一度だけ出力する（既定値 `log` と重複出力しない）。
- [x] 試行中の失敗（`pipeline_connect_failed`）は `warn`、最終結果（`pipeline_connect_result`）の失敗は `error`（成功・取消は `info`）とし、`level` と該当する `outcome` の両方で判別できる。現在の本文、`stage`、会話ID、世代、試行回数、原因など各イベントが持つ情報を保ち、既存の明示的なイベント名も維持する。

## 確認方法

[接続ログテスト](../../../sincromisor-server/sincro-rtc/internal/pipeline/connect_logs_test.go)と本番用ロガー（`newJSONLogger`）のJSONL出力で3イベントを確認する。JSONの重複キーがないこと、および[中央ログ診断の既存テスト](../../../scripts/tests/log-diagnostics.test.mjs)が参照する `_msg`・`stage` が維持されることを点検し、[ログ基盤設計](../../../documents/design/infrastructure/logging.md)に変更前後のログの検索方法を記す。

## 確認結果

RTCの対象2パッケージの全テストとgo vetが通過した。本番JSONLのイベントキー重複、試行・最終失敗の重大度、成功・取消を確認した。中央診断用の実出力をVictoriaLogsに投入し、既存の本文とstage、新しいeventで中断3件・試行失敗1件・最終結果5件を照合した。
