# レビュー: task-261212131754-restore-window-scene-storage

## 判定

APPROVED

## 理由・申し送り

- 保存処理が正規化済みの定義を記録し、二つの読み戻し処理が外部入力用の検証を再実行することを確認した。保存済みの素材と公開形式の検証を保つ条件は、現在の構成で検証できる。[保存処理](../../../sincromisor-frontend/src/character/scene/packages/localSceneStorage.ts)・[背景定義](../../../sincromisor-frontend/src/character/scene/packages/scenePackage.ts)

## 自律補完

- `AUTO_FIX` として、テストでは修正前に保存された正規化済みの定義と画像を事前に置き、その状態からの復元を確認する。旧形式を受理する必要はなく、有効な背景を引き続き一覧に出せるよう、非対応レコードの扱いを実装時に確認する。[個人背景のブラウザー試験](../../../sincromisor-frontend/tests/ui/localScenePackages.spec.ts)
