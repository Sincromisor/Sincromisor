# レビュー: task-261212131754-recover-rapid-mic-switch

## 判定

APPROVED

## 理由・申し送り

- 改訂後の仕様は、元トラックの所有を示す「使用中」と、加工音声を送れる `ready` を区別している。取得側が旧トラックを停止した後で制御側が選択変更を検出するため、送信できる音声を失った場合に既存の再試行へ戻す条件には根拠がある。[音声の取得処理](../../../sincromisor-frontend/src/features/media/userMedia/userMediaAcquisition.ts)・[切替制御](../../../sincromisor-frontend/src/app/controller/sincroAudioInputController.ts)・[機器の使用表示](../../../documents/design/frontend/app-shell.md#体験の終了と機器の使用)

## 自律補完

- なし。旧 `AudioContext` が閉じる場合を踏まえ、Aの継続を選ぶときは実際の加工後の音声を確認する条件が本文に入っている。[音声加工処理](../../../sincromisor-frontend/src/features/media/vad/userMediaAudioProcessor.ts)
