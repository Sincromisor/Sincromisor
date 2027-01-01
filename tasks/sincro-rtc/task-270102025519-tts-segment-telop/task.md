# モーラのない合成音声に区間単位のテロップを同期する

## 背景と目的

[出力処理](../../../sincromisor-server/sincro-rtc/internal/media/output/frame.go)は有効モーラのあるフレームにだけテロップを生成する。`mora_queue=[]` が許される合成区間で、口形推定とは独立して本文を表示する。

## 完了条件

- [x] モーラ列が空で本文のある合成要求は、先頭のPCMを実際に送出する20ms枠に合わせて `telop_ch` へ区間本文を送る。受信時やバッファ待ちで先に出さない。通常のモーラと区別できる区間通知を定義し、同じ発話の複数区間を区別する。
- [x] フロントは区間本文をテロップへ一度だけ反映し、モーラや口形期限を生成しない。非順序・欠落を許容し、遅着による巻き戻りや二重追加を防ぐ。取消・接続世代変更後に旧表示が復活しない。
- [x] DataChannelの破壊的変更として[RTC契約](../../../documents/design/contracts/frontend-rtc.md)に区間通知の識別、順序、時刻、欠落時の例を記し、[音声契約](../../../documents/design/contracts/audio-pipeline-websocket.md)に空配列の扱いを記す。従来のモーラ通知・翻訳・MessagePackの形を保つ。

## 変更範囲

[Goの出力](../../../sincromisor-server/sincro-rtc/internal/media/output/)とRTC送信、[受信スキーマ](../../../sincromisor-frontend/src/features/rtc/rtcBoundarySchema.ts)、[会話表示](../../../sincromisor-frontend/src/features/conversation/)と購読側を同時更新する。wLipSyncの準備・再生は別件。疑似モーラや確実な配送を前提としない。

## 確認方法

Goの再生時計とフロントの受信処理で共通の通知例を確認する。同一発話の連続区間、遅着・取消、従来のモーラ付き音声でテロップと口形の状態を照合する。

## 確認結果

Go の再生時計・RTC・データチャネル試験と go vet、フロント型検査とテスト（1193件成功、3件スキップ）、npm run gate が成功。区間通知の JSON 例と時刻を双方で確認した。
