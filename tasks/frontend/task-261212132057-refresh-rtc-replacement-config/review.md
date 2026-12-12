# レビュー: task-261212132057-refresh-rtc-replacement-config

## 判定

APPROVED

## 理由・申し送り

- 新規セッションへの置換は新しい初回Offerを作る。そこで設定を取り直し、利用可能な会話モードを確認する要件は既存契約に沿う。既存の置換試験と体験制御試験で、接続先、停止、明示再試行を確認できる。[RTC契約](../../../documents/design/contracts/frontend-rtc.md)・[接続置換処理](../../../sincromisor-frontend/src/features/rtc/rtcTalkClient.ts)

## 自律補完

- `AUTO_FIX` として、再取得は旧方式からも通る共通のセッション置換に適用する。接続の有効性を取得の成功時と失敗時の両方で確認し、取得待ちに差し替わった最新の音声トラックを引き継ぐ。失敗時は接続欄の再試行状態へ遷移し、保持できた音声を再利用する。共有の設定取得が候補一覧を更新しても、停止済み接続の状態や通知は変えない。[接続置換処理](../../../sincromisor-frontend/src/features/rtc/rtcTalkClient.ts)・[設定取得処理](../../../sincromisor-frontend/src/features/rtc/sincroRtcConfigManager.ts)・[共通枠組み](../../../documents/design/frontend/app-shell.md)
