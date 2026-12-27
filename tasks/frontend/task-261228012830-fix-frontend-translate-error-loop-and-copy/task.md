# translateモードのerror受信時再接続ループ抑止とUI文言・プリセットURL解決を修正する

## 背景 / 目的

リアルタイム音声翻訳（`translate`）フロントエンドの監査で、以下の契約違反・UI 不整合が見つかった。

1. 契約 `documents/design/contracts/speech-translator-websocket.md` では切断・異常時に自動再接続せず `error` を通知してセッション終了する仕様であり、Go 側 `sincro-rtc` は `translate_status(error)` 送出直後に PeerConnection を閉じる。しかしフロントエンドは `translate_status(error)` で `RTCTalkClient` を停止しないため、ICE 切断 → `runRestartNegotiation()` → HTTP 410 → `replaceBundle()` が自動発火し、`TranslateConversationState.reset()` でエラー表示を消去したうえで無限再接続ループに陥る。
2. `rtcConnectionStateHandler.ts`・`rtcTalkModeMessages.ts`・`sincroRtcSessionController.ts` で `translate` モードの接続・停止メッセージが「音声認識・合成システム」と表示される。
3. `voiceSampleConverter.ts` のプリセット音声取得が `fetch("/media/translate-voices/...")` と先頭 `/` 固定になっており、`audioLipSyncController.ts` と異なり `import.meta.env.BASE_URL` を参照していない。

## 完了条件（受け入れ条件）

- [x] `translate_status(error)` を受信した際、フロントエンドが当該 RTC 世代を自動再接続不可の終端状態として即座に停止し、`TranslateStatus` の `phase: "error"` とエラー表示を保持したまま利用者の明示操作を待つようにする。また `talkMode === "translate"` の 404/410 等で自動 `replaceBundle()` が発火しないことを単体テストで検証する。
- [x] `rtcConnectionStateHandler.ts`・`rtcTalkModeMessages.ts`・`sincroRtcSessionController.ts` に `talkMode === "translate"` の分岐（「リアルタイム音声翻訳」）を追加し、単体テストで検証する。
- [x] `voiceSampleConverter.ts` のプリセット音声 URL 解決を `import.meta.env.BASE_URL` 基準へ揃える。

## 変更範囲

- `sincromisor-frontend/src/features/rtc/`（`rtcTalkClient.ts`, `rtcConnectionStateHandler.ts`, `rtcTalkModeMessages.ts` ほか関連モジュール）
- `sincromisor-frontend/src/app/controller/`（`translateSession.ts`, `sincroRtcSessionController.ts`）
- `sincromisor-frontend/src/features/translate/voiceSampleConverter.ts`
- `sincromisor-frontend/tests/`
- 今回は行わないこと: トップページ（`src/pages/main/index.html`）の 2 択レイアウト変更（意図的に採用された新版トップを維持し、ガイド文書側を別タスクで同期する）。

## 確認方法

- `npm --prefix sincromisor-frontend run typecheck`
- `npm --prefix sincromisor-frontend run test`
- `npm --prefix sincromisor-frontend run check`（または対象ファイルへの Biome 検査）
- `npm run tasks:check:structure`

## 関連

- 関連タスク: [translate声色見本・RTC契約](../../realtime-translate/task-261219230419-frontend-translate-voice-and-rtc/task.md)、[translate UI・テロップ](../../realtime-translate/task-261219230428-frontend-translate-ui-and-telop/task.md)

## 確認結果

- フロントエンド全テスト1092件が通過、既存3件はスキップ（並行数4で実行）。追加のプリセットURLを含む対象試験5件も通過。
- 型検査、変更対象のBiome検査、構造検査は通過。
- コメント点検: PASS。翻訳終端と通常のRTC復旧の境界、正常完了の末尾再生待ちを明記した。
