# 個人用の窓辺背景を保存後も一覧表示し復元できるようにする

## 背景

[個人背景の保存](../task-261207002054-scene-package-import/task.md)では再読み込み後の取得を保証している。[形式変更](../task-261207022141-scene-package-format-redesign/task.md)後は、[ZIPの読込](../../../sincromisor-frontend/src/character/scene/packages/localSceneZip.ts)が正規化した定義をそのまま保存し、[一覧と個別取得](../../../sincromisor-frontend/src/character/scene/packages/localSceneStorage.ts)が再び外部入力用の `parseScenePackage` へ渡している。

Chromeで静止画と `sunlight` を省略した窓辺を登録すると、両方の保存が成功しても再読み込み後に一覧全体と窓辺の取得が `art.sunlight` で失敗した。省略時に保存した空配列を外部形式が拒否する。同梱の窓辺と湖畔の部屋も、正規化後の時刻が文字列からオブジェクトに変わり、再検証が `art.timeline.0.from` で失敗する。

## 変更範囲と完了条件

- [x] [定義の検証](../../../sincromisor-frontend/src/character/scene/packages/scenePackage.ts)と保存・復元の境界を揃え、現行版で既に保存された正規化済みの定義と新規登録の両方を、全設定の初期化や再登録なしで読み出せる。画像と他の登録を保持する。
- [x] 有効な窓辺を追加すると、追加直後と再読み込み後の一覧に既存の静止画と窓辺が並び、選択時に参照画像と時刻指定を復元できる。未対応の定義が混在しても有効な背景を一覧から選べる。個別削除後も他の背景が利用できる。
- [x] [公開形式](../../../documents/design/frontend/scene-packages.md)の検証を緩めない。廃止済みの定義形式への対応や配布素材の変更は含めない。

## 確認方法

[個人背景のブラウザー試験](../../../sincromisor-frontend/tests/ui/localScenePackages.spec.ts)の「同梱の窓辺全素材」は旧 `low`・`middle`・`high` を生成し、保存前に `Invalid scene definition` で失敗する。[同梱定義](../../../sincromisor-frontend/public/images/scenes/scene.json)と実際の参照素材を使い、登録後の一覧・再読み込み・個別取得をChromeのIndexedDBで確認する。日差し省略時と保存済み定義の読み戻しも対象試験に含める。

## 確認結果

Chromeの `localScenePackages.spec.ts` 4件で、同梱の全参照画像と時刻、日差し省略時の新規登録と事前保存済みの定義・画像、未対応の定義との混在、再読込と個別削除を確認した。公開形式の検証を維持し、関連単体試験10件、型検査、Biome、文書整形も通過した。
