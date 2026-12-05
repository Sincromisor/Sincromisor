# PythonサービスのConsul再登録ログを状態変化と定期要約にまとめる

## 背景と変更範囲

[PythonのConsul登録処理](../../../sincromisor-server/sincro-config/src/sincro_config/ServiceDiscoveryReporter.py)は、同じサービスを30秒ごとに再登録し、毎回「開始」と「成功」のログを出力する。変更対象はこの登録処理のログ出力と設計文書に限定し、Consulへの登録・解除の動作自体は変えない。

## 完了条件

- [x] 初回登録、登録先のIP・サービスIDの変更、登録失敗、失敗後の最初の成功（復旧）、終了時の登録解除を区別し、即時にログを出力する。安定時の定期再登録は、対象期間と成功件数をまとめた定期要約ログにする。
- [x] 登録周期、Consulに送る死活確認チェック定義、失敗後の再試行、登録済みIDごとに一度だけ行う終了時解除を維持する。`event=service_discovery` の `target_service`・`stage`・`outcome` と安全な失敗理由で結果を照合できる。

## 確認方法

[登録と復旧の既存テスト](../../../sincromisor-server/sincro-config/tests/test_discovery_diagnostics.py)で時刻とConsul応答を制御する。連続成功、失敗、復旧、サービスID変更の順で、Consul登録の呼び出し回数とログの件数・内容を別々に確認し、[ログ基盤設計](../../../documents/design/infrastructure/logging.md)の登録ログの説明を同期する。

## 確認結果

Consulを模擬した3件の試験で、7回の登録に対する初回・要約・失敗・復旧・IP変更の5行、同一IDの終了時解除が1回であること、チェックの登録と再試行を確認した。型検査も通過した。
