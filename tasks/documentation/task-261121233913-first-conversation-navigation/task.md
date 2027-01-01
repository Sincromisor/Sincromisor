# 初回の会話開始手順を現在の画面表示に合わせる

## 背景

[READMEのクライアント利用手順](../../../README.md#サーバーを起動するクイックスタート)は、最初に `Simple Interface` を選ぶよう案内している。現在のトップページでは、体験を選んで「この体験をはじめる」を押すと機器の設定へ進む。また、WSLの導入後の手順からREADMEの起動方法へのリンクに、変更前の見出し名が残っている。

## 変更範囲

ルートのREADMEの初回操作と画面名を更新する。[WSL手順](../../../utils/setup-devenv/README.md)では、READMEの「ローカル環境でサーバーを動かす」へのリンク先を修正する。同じ節のポートとUDPの案内は[接続確認手順のタスク](../../infrastructure/task-261121233913-wsl-web-and-media-connectivity/task.md)が扱う。

## 完了条件と確認方法

- [x] [トップページ](../../../sincromisor-frontend/src/pages/main/index.html)と[設定画面の開始ボタン](../../../sincromisor-frontend/src/features/dialog/react/configurationDialogSettingsFooter.tsx)を照合する。「キャラクターと話す」または「キャラクターになる」を選び、会話ページで機器を設定して「開始する」までを、画面に表示される名前で案内する。360度カメラの案内も現在の表示名に合わせる。
- [x] WSL手順からREADMEの該当見出しへ移動できることを確認する。

## 確認結果

トップページの体験選択・遷移ボタン・別表示名と、設定画面の開始ボタンをソースと照合した。WSL手順の相対リンクとREADMEの見出しの一致も確認した。
