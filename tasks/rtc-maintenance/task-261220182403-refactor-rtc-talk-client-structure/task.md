# RTCTalkClientの引数集約・世代終了手順の共通化とICE候補送信キューの分離

## 背景 / 目的

ここ10日間の translate モード対応やセッション置換前設定再確認の追加により、`sincromisor-frontend/src/features/rtc/rtcTalkClient.ts` が577行（`structure-threshold-exception`）へ肥大化し、以下の構造課題が生じている。

- `constructor` が位置引数7個（[コード構造ルール](../../../documents/rules/code-structure.md) のハード上限4個を超過）であり、コールバックの受け渡しがコンストラクタ引数と公開 mutable フィールドへ分裂している。
- `stop()`・`replaceBundle()`・`terminalFailure()` の3箇所で同一の世代クローズ手順（タイマー停止・診断停止・候補リセット・Abort・世代更新・PeerConnection クローズ）が重複している。
- WebRTC シグナリング調停内に `talkMode` 別日本語メッセージ生成と ICE 候補キュー/FIFO 送信列（約90行）およびマジックリテラル `64` が混在している。

シグナリング契約・ICE restart・世代競合防御の振る舞いを維持したまま構造を整理する。

## 完了条件（受け入れ条件）

- [ ] `RTCTalkClient` のコンストラクタ引数をオプションオブジェクト（`RTCTalkClientOptions`）へ集約し、呼び出し元とテストを更新する。
- [ ] `stop()`・`replaceBundle()`・`terminalFailure()` に重複している世代クローズ手順を単一の内部メソッドへ集約する。
- [ ] `talkMode` 別の接続・失敗メッセージ生成を純粋モジュール（`rtcTalkModeMessages.ts`）へ分離し、ICE 候補キュー・上限監視（`MAX_PENDING_ICE_CANDIDATES = 64`）・FIFO 送信を専用クラス（`rtcIceCandidateFlight.ts`）へ抽出する。
- [ ] フロントエンドの Biome 検査・型検査・RTC関連 Vitest スイート・`tasks:check:frontend-structure` がすべて通過する。

## 設計判断

- セッション世代の原子的な競合防御と `onRemoteAudioTrack` 等の既存コールバック契約は壊さない。
- `RTCTalkClient` 本体が300行以下に収まる場合は `structure-threshold-exception` も撤去する。やむを得ず300行を超える場合は責務分割後の妥当な理由のみ残す。

## スコープ境界

- 対象: `sincromisor-frontend/src/features/rtc/rtcTalkClient.ts`、新設する `rtcTalkModeMessages.ts` / `rtcIceCandidateFlight.ts`、呼び出し元（`sincroRtcSessionController.ts` 等）、および RTC 関連テスト。
- 対象外: サーバー側 `sincro-rtc` や RTC 通信契約の変更。

## 実装方針

- ICE 候補のバッファ上限超過監視・FIFO 送信・世代切替時リセットを `RtcIceCandidateFlight` へカプセル化する。
- 3箇所の世代クローズ手順を `teardownGeneration()` 相当のヘルパーへ統合し、呼び出し側で後続動作（停止通知・再接続・終端失敗）だけを分岐させる。

## テスト

- `npm --prefix sincromisor-frontend run typecheck`
- `npx --prefix sincromisor-frontend biome check`（変更ファイル対象）
- `npm --prefix sincromisor-frontend run test --`（`features/rtc`・`app/controller` の RTC 関連テスト）
- `npm run tasks:check:frontend-structure`

## ドキュメント同期の要否

公開通信契約・設定項目を変更しない内部整理のため、設計文書の更新は不要。
