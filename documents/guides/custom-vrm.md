# キャラクター（VRM 1.0）を差し替える

## 目的と前提

Sincromisor のキャラクターには [VRM 1.0 形式](https://vrm.dev/vrm1/) のモデルを利用できる。利用する端末だけで差し替える方法と、サーバーの既定モデルを再ビルドなしで差し替える方法の 2 通りがある。

## 1. ブラウザー側で差し替える（自分の端末のみ）

1. 会話画面を開いた直後の設定ダイアログで、利用したい `.vrm` ファイルを選択するかドラッグ＆ドロップする。
2. 登録した VRM ファイルはブラウザーのキャッシュに保存され、サーバーにはアップロードされない。

## 2. サーバーの既定モデルを差し替える（全利用者の初期モデル）

ホスト側の `volumes/characters/default.vrm` へ VRM 1.0 ファイルを配置する。コンテナイメージの再ビルドやコンテナ再起動は不要である。

```sh
cp /path/to/your-model.vrm volumes/characters/default.vrm
chmod 644 volumes/characters/default.vrm
```

- `volumes/characters/default.vrm` が存在する場合のみ、`sincro-frontend` と `sincro-rtc` が `/characters/default.vrm` として優先配信する（`Cache-Control: no-cache`）。
- ファイルを削除するとイメージ同梱の既定モデルへ戻る。
- すでにブラウザー側で別の VRM を登録済みの端末では、設定ダイアログで既定モデルへ戻すか再読み込みして確認する。
- `volumes/characters/*.vrm` は `.gitignore` 対象のため Git には含まれない。
