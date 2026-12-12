# マイクの連続切替で送信音声を失ったときに復旧できるようにする

## 背景

[マイク終了時の回復](../task-261205230142-recover-ended-microphone/task.md)に関連する。Aで接続中にBを選び、Bの取得待ちにCを選ぶ。Bの取得・加工が成功した後、Cの取得を `NotFoundError` で失敗させた。既存の体験制御試験と同じ模擬機器で、AとBの加工済みトラックは両方 `ended`、Bの元入力は `live`、音声状態は `ready` のまま、RTC停止は0回となった。

[取得処理](../../../sincromisor-frontend/src/features/media/userMedia/userMediaAcquisition.ts)がAを停止した後、[切替処理](../../../sincromisor-frontend/src/app/controller/sincroAudioInputController.ts)が古い要求と判定してBの送信用トラックを停止する。続くCの取得失敗では通知だけを行い、送信できるトラックが残っているかを確認していない。

[機器の使用表示](../../../documents/design/frontend/app-shell.md)は実トラックの所有状態を示す。Bの元入力を保持していれば「使用中」と表示する根拠がある。ここでの問題は、送信音声がなくても音声状態が利用可のままになり、復旧操作へ進めないことにある。表示をRTCの成否から決める変更は行わない。

## 変更範囲と完了条件

- [x] マイク取得と切替の処理で、要求の有効性を確認する時点と旧入力の解放を揃える。後から選択が変わったBを新たに送信せず、使わない元入力と加工済みトラックを解放する。
- [x] Cを取得できないとき、利用可能なAを維持できればその音声を継続する。現用入力を失った場合は[既存の失敗経路](../../../sincromisor-frontend/src/app/controller/sincroController.ts)でRTCを一度停止し、音声だけを明示再試行できる。送信不能のまま `ready` にしない。
- [x] Cの取得に成功したときはCだけを送信用に差し替える。追跡・較正や通信形式は変更しない。

## 確認方法

[音声加工処理](../../../sincromisor-frontend/src/features/media/vad/userMediaAudioProcessor.ts)は再構築の冒頭で既存の `AudioContext` を閉じる。Aを継続利用する場合は、トラックの状態に加え、実際の加工処理を通してAの音声が送信用トラックに届くことを確認する。

[体験制御の試験](../../../sincromisor-frontend/src/app/controller/__tests__/sincroExperienceEnd.test.ts)でBの取得を保留して上記の順序を作る。Cの失敗と成功で、送信先への引渡し、各トラックの生存状態、音声状態と停止回数を照合する。入力喪失時は[既存の再試行仕様](../../../documents/design/frontend/app-shell.md)に沿って再開を確認する。

## 確認結果

取得待ちに失効したBは加工前に解放し、加工中に失効した場合は送信せず、次の取得失敗で音声の再試行へ戻す。体験制御と音声加工の33試験でCの成功・失敗、停止回数、音声だけの再開を確認した。Chromeの `microphoneSwitch.spec.ts` で切替失敗後にAの合成音を発生させ、実際の加工済みトラックで波形を検出した。型検査と変更ファイルのBiome検査も通過した。
