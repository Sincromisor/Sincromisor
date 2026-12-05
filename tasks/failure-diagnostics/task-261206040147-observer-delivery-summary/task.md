# ログ配送の正常時出力をまとめて収集異常を重大度で検索できるようにする

## 背景と変更範囲

[配送監視](../../../Docker/logging/observer/delivery.go)は送信累計や最終成功観測時刻が変わるたびに `logging_delivery` を出力するため、平常時も高頻度でログが記録される。また、[出力処理](../../../Docker/logging/observer/main.go)がすべての監視結果に一律 `level=info` を付けているため、収集異常を `level=error` で検索できない。観測周期とログ出力の頻度を分離し、異常に適切な重大度を付ける。

## 完了条件

- [x] 初回観測と配送状態の変化を即時に記録し、平常時の配送件数・対象期間・最終成功観測時刻は定期要約ログにする。5秒ごとの判定周期、累計の保存、再起動時の扱い、異常時のHTTP 503応答（`/collector`・`/health`）を維持する。
- [x] `observer_query` の `status=critical` は `level=error`、`status=passing` は `level=info` とし、既存の `source`・`status`・`reason` でも検索できる。起動・終了失敗などの既存失敗イベントも `info` へ上書きしない。破棄（`logging_discarded`）・原本消失・不明区間（`logging_loss_unknown`）・復旧（`logging_recovery`）の記録は通常の配送要約から独立して残す。不明件数は `null` のまま扱う。

## 確認方法

[配送監視のテスト](../../../Docker/logging/observer/delivery_test.go)で時計と指標を進め、送信成功の連続、滞留または破棄、復旧を再現する。要約ログの件数と出力回数、重大度、異常判定を照合し、[ログ基盤設計](../../../documents/design/infrastructure/logging.md)に新しい出力条件を記す。

## 確認結果

Go試験とgo vetが通過した。5秒刻みの60回の増加が1件の要約になること、破棄・滞留と復旧の即時出力、通常と死活確認の送信先ごとの異常、重大度、起動識別子と原本消失の扱いを確認した。
