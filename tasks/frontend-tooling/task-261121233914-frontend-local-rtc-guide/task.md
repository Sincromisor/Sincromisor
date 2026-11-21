# フロントエンドの開発手順にRTC接続と音声の折り返し確認を案内する

## 背景

Viteを単体起動すると `/simple-vrm/` は表示できるが、[RTC設定の取得処理](../../../sincromisor-frontend/src/features/rtc/sincroRtcConfigManager.ts)が同じオリジンに要求する `/api/v1/RTCSignalingServer/config.json` は404になる。フロントエンドの開発手順から、実際の音声接続を確認する方法をたどりにくい。

## 変更範囲

[フロントエンドの「開発時の起動とビルド」](../../../documents/design/frontend/pages.md#開発時の起動とビルド)に、画面を編集する場合と音声を往復させる場合の入口を書き分ける。RTCの起動引数やポートは既存手順へリンクし、操作手順の重複を避ける。変更対象は開発者向けの案内とする。

## 完了条件と確認方法

- [x] Vite単体でページを表示したときにRTC設定の取得が404になる理由と、実接続にはビルドしたフロントエンドをRTCから配信する方法があることを説明する。
- [x] 案内から[RTCのローカルChrome動作確認](../../../sincromisor-server/sincro-rtc/README.md#ローカルchrome動作確認)へ移動でき、Consulや下流サービスを起動せずに「入力音声を折り返す」でマイクの音声往復を確認できることが分かる。リンク先の起動方法と[画面のモード名](../../../sincromisor-frontend/src/pages/main/index.html)を照合する。

## 確認結果

設定取得先とViteのサーバー設定を照合した。設計索引からページ構成を経てRTCの起動手順へ移動でき、トップページとRTC手順の折り返しモード名が一致することを確認した。
