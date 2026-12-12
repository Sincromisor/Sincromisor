# RTCセッションを置き換える前に接続設定と会話モードを再確認する

## 背景

[会話モードのタスク](../../multimodal-asr/task-261123214536-mode-capabilities/task.md)と[RTC契約](../../../documents/design/contracts/frontend-rtc.md)は新規接続時に配置を再確認し、選択中のモードが使えなければ理由を示して選び直しを待つとしている。

[アプリからの開始](../../../sincromisor-frontend/src/app/controller/sincroRtcSessionController.ts)では設定を取得するが、[RTCクライアント](../../../sincromisor-frontend/src/features/rtc/rtcTalkClient.ts)の `replaceBundle` は生成時の `sincroConfig` を使って新しい接続を作り、初回Offerへ進む。例えば `sincro` 利用中に配置が `chat` 専用へ変わり、更新Offerが410になると、古いモードで初回Offerを送る。[Goの受付処理](../../../sincromisor-server/sincro-rtc/internal/signaling/http_offer.go)はこれを422で拒否する。フロントの失敗経路でもモード一覧は更新されない。

## 変更範囲と完了条件

- [x] 更新Offer・候補送信の404または410などで新規セッションへ置き換える際は、[設定取得処理](../../../sincromisor-frontend/src/features/rtc/sincroRtcConfigManager.ts)で `config.json` を再取得する。選択中のモードが使える場合だけ最新の接続先・ICE設定で置き換え、旧セッションID、要求ID、送信トラックの扱いは既存契約を維持する。
- [x] 未提供のモードで初回Offerを送らず、設定欄に理由と現在の候補を示す。設定取得失敗時も含めて[既存の明示再試行](../../../documents/design/frontend/app-shell.md)へ戻せる。自動で別モードに切り替えない。
- [x] 取得待ちに停止したら後着の設定やエラーで接続を作らず、停止状態を上書きしない。同一セッション内のICE再接続、診断モードの許可条件、サーバーと通信形式は変えない。

## 確認方法

[接続置換試験](../../../sincromisor-frontend/src/features/rtc/__tests__/rtcTalkClient.test.ts)で設定を差し替え、継続可能なときの新しい接続先、専用配置への変更時のOffer抑止、待機中停止を確認する。[体験制御試験](../../../sincromisor-frontend/src/app/controller/__tests__/sincroExperienceEnd.test.ts)で未提供・取得失敗の表示から利用者の操作で再開できることを確認する。

## 確認結果

更新Offer・候補送信の404/410と旧方式の置換で設定を再取得し、最新の接続先・ICE設定、旧セッションIDと新要求ID、待機中のマイク変更を確認した。専用配置への変更で候補一覧を更新し、未提供時は初回Offerを抑止した。取得失敗・未提供からの明示再試行、待機中停止後の成功・失敗、同一セッションのICE再接続と診断モードを含む90試験、型・構造・Biome・文書整形の検査が通過した。
