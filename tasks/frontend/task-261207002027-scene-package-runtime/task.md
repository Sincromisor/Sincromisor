# 会話画面のシーン選択と描画をパッケージから解決する

## 目的

[既存のシーン一覧](../../../sincromisor-frontend/src/character/scene/conversationScenes.ts)の固定IDと、設定画面・背景・照明に分散している窓辺専用の判定を、登録された定義から解決する。後続タスクが追加する配布元を同じ経路につなげる。

## 変更範囲

`app/settings/sincroAppSettingsDocument.ts`、起動前後のシーン選択、`app/shell` の背景とプレビュー、`app/bootstrap/sincroVrmInitializer.ts`、`character/scene/vrmScene.ts` を対象とする。素材取得は登録元に任せ、描画側は解決済み定義を使う。組み込み室内・OBSは既存定義を利用し、窓辺は素材移行が完了するまで既存描画につなぐ。管理者カタログと個人保存は個別タスクで接続する。

## 完了条件と確認

- [ ] 静止画の追加定義を登録すると、`simple-vrm` の通常の選択欄、プレビュー、本画面、人物照明に反映できる。パッケージごとのID分岐を増やさず、対応する背景だけに環境設定を表示する。
- [ ] 室内の主光源・環境光・影、窓辺、OBS透過を往復できる。既存のページ別 `sceneId` と旧 `transparentBackground` が従来どおり復元され、VRM360・Looking Glassの固有描画も維持される。
- [ ] 保存済みの動的IDは登録元の読み込み中や一時的な接続失敗で上書きしない。対象が存在しないと確定したときは標準室内に戻れる。取得の遅いシーンから別のシーンへ移っても古い背景・照明を適用しない。本画面・プレビューは表示中の素材参照をそれぞれ保持し、切替・終了・取得失敗では不要になった参照だけを解放する。
- [ ] 設定復元と既存シーン切替の対象試験、追加定義を通常画面で選ぶ確認を行い、[キャラクター設計](../../../documents/design/frontend/character/overview.md)と[設定設計](../../../documents/design/frontend/setting-and-debug-ui/settings-design.md)に同期する。
