# sincro-rtc翻訳ブリッジのreadyタイムアウト分類とfinish時の入力キュー排出を修正する

## 背景 / 目的

リアルタイム音声翻訳（`translate`）の監査で、`sincro-rtc` 翻訳ブリッジ（`internal/translate/bridge.go`）に次の 2 点の契約・挙動不整合が見つかった。

1. 契約 `documents/design/contracts/speech-translator-websocket.md` では初期化 `ready` 待機期限（10 秒）の超過を `session_timeout` と定義しているが、`readReadyEvent` が `context.DeadlineExceeded` を判定せず一律 `translator_unavailable` として返している。
2. `Bridge.send()` がループ先頭で `<-b.finish` を優先 `select` しているため、クライアントの `translate_finish` 受理時点で `b.input` に滞留している直前の PCM フレーム（最大 500 ms）を送信せずに破棄して `finish` を送ってしまう。

## 完了条件（受け入れ条件）

- [x] `internal/translate/bridge.go` の `readReadyEvent` で `errors.Is(readyCtx.Err(), context.DeadlineExceeded)` を先に判定し、`CodeSessionTimeout` を返すように修正し、単体テストで検証する。
- [x] `internal/translate/bridge.go` の `send()` で `<-b.finish` 検知後に `b.input` へ既に積まれている PCM フレームを非ブロッキングで排出してから `writeFinish` を送信するように修正し、発話末尾フレームが欠落しないことを単体テストで検証する。
- [x] `documents/design/backend/services/sincro-rtc.md` の責務境界表に `internal/translate` パッケージを追記して本文と同期する。

## 変更範囲

- `sincromisor-server/sincro-rtc/internal/translate/bridge.go`
- `sincromisor-server/sincro-rtc/internal/translate/bridge_test.go`
- `documents/design/backend/services/sincro-rtc.md`
- 今回は行わないこと: 翻訳 WebSocket 契約自体の変更、`speech-translator` Python 側の変更。

## 確認方法

- `cd sincromisor-server/sincro-rtc && go test -count=1 ./internal/translate/...`
- `npm run tasks:check:structure`
- `npm run check:md`

## 関連

- 関連タスク: [sincro-rtc翻訳ブリッジ](../../realtime-translate/task-261219230408-sincro-rtc-translate-bridge/task.md)

## 確認結果

- `go test -count=1 ./internal/translate/...`、構造検査、Markdown 検査はすべて通過。
- コメント点検: PASS。入力受付終了後の排出順序を明記した。
