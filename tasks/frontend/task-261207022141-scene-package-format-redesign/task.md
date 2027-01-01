# シーン定義形式を区間指定と任意日差しで整理する

## 背景 / 目的

[scene.json](../../../sincromisor-frontend/public/images/scenes/scene.json) の窓辺シーン定義は、時系列変化（`timeline`）で標準採光へ戻すための空フレームや画像の重複記述が必要であり、日差し（`low` / `middle` / `high`）や `months` 12項目、`rain` / `snow`、`rich` / `light` ペアもすべて必須となっている。

負債を残さない方針で既存バージョンを整理して `version: 1` に統一し、表現の柔軟さとシーン作成コストの削減を両立する。あわせて、将来の Three.js シェーダー制御でも同じ太陽・時系列の環境モデルを再利用できるよう、環境計算層と画像描画層の責務を分離する。

## 完了条件（受け入れ条件）

- [x] `scene.json` のバージョンを `version: 1` に統一し、旧 `version: 2`・旧 `low` / `middle` / `high` 必須定義・旧 `at` キーフレーム形式を廃止する（破壊的変更）。
- [x] 画像参照（`room` / `sunlight` / `timeline[].room`）で単一パス文字列と `{ rich, light }` の両方を受理し、`months` は単一パス・月別マップ（`default` + `"1"`〜`"12"`）・12要素配列を受理し、`rain` / `snow` を任意とする。
- [x] 日差し定義を任意の `sunlight`（省略 / 1枚 / 角度別配列 `[{ angle, image }]`）へ統一し、[windowSun.ts](../../../sincromisor-frontend/src/character/scene/windowSun.ts) から画像プレート固有の判定を分離する。
- [x] `timeline` を区間指定（`from`, `to`, `fadeIn`, `fadeOut`, `room`, `sky`, `skyColor`, `keyColor`, `brightnessOffset`, `lampOffset`）とし、時刻記法に `"HH:MM"` と `"sunrise±Nm"` / `"sunset±Nm"` を受理する。明るさ・室内灯は標準カーブへの相対補正として適用する。
- [x] 太陽幾何・時系列環境解決（[windowSun.ts](../../../sincromisor-frontend/src/character/scene/windowSun.ts)・[windowDayCycle.ts](../../../sincromisor-frontend/src/character/scene/windowDayCycle.ts)・[windowEnvironment.ts](../../../sincromisor-frontend/src/character/scene/windowEnvironment.ts)）が画像固有表現に依存せず、画像合成層（[windowPaint.ts](../../../sincromisor-frontend/src/character/scene/windowPaint.ts)）と分離されている。
- [x] 同梱の [scene.json](../../../sincromisor-frontend/public/images/scenes/scene.json) と描画側（[windowBackdrop.tsx](../../../sincromisor-frontend/src/app/shell/windowBackdrop.tsx)）が新形式で動作し、対象テスト・Biome・型検査が通る。

## 設計判断

- **既存版の廃止（破壊的変更）**: 個人開発として負債を残さないため、`version: 1` のみを受理する新仕様へ刷新する。静止画シーン（`kind: "image"`）の形式は変わらないため、同梱の作例ZIPはそのまま有効。
- **区間指定の重み計算**: `from`〜`to` の区間内（日付またぎ対応）を重み `1`、前後の `fadeIn` / `fadeOut` 分で `0..1` に線形遷移させる。複数区間が重なった場合は配列の後ろ優先で色・画像を合成し、明るさ・室内灯オフセットは重み付きで加算したうえで規定範囲（`brightness`: 0〜2、`lamp`: 0〜1）に収める。
- **将来のシェーダー拡張への備え**: `windowDayCycle` は画像型に依存しないジェネリックな区間評価と環境値（`sky`, `key`, `tint`, `brightness`, `lamp`）を返し、`windowSun` は純粋な太陽幾何（`east`, `south`, `up`, `altitude`, `projectedAngle`, `sunrise`, `sunset`, `daylight`, `incidence`）のみを返す。

## スコープ境界

- 本タスクで行うこと: スキーマ・環境計算・画像合成・描画コンポーネント・同梱 `scene.json`・単体テストの刷新。
- 本タスクで行わないこと: 設計文書と作成ガイドの更新（後続タスク `task-261207022147-scene-package-docs-update` で実施）、Three.js シェーダー描画自体の実装。

## 実装方針

- [scenePackage.ts](../../../sincromisor-frontend/src/character/scene/packages/scenePackage.ts): 新スキーマと正規化（`ImagePair`, `TimeAnchor`, `SunlightStop`, `DayPhase`）を定義する。
- [windowSun.ts](../../../sincromisor-frontend/src/character/scene/windowSun.ts): `plates` を削除し、`projectedAngle` を含む太陽幾何を返す。
- [windowDayCycle.ts](../../../sincromisor-frontend/src/character/scene/windowDayCycle.ts): `TimeAnchor` 解決、区間重み計算 `phaseWeight`、相対補正を含む環境計算を実装する。
- [windowEnvironment.ts](../../../sincromisor-frontend/src/character/scene/windowEnvironment.ts): `sunPosition` と `cycle` を統合して `WindowEnvironment` を組み立てる。
- [windowPaint.ts](../../../sincromisor-frontend/src/character/scene/windowPaint.ts)・[windowBackdrop.tsx](../../../sincromisor-frontend/src/app/shell/windowBackdrop.tsx): 任意の `sunlight`・`rain`・`snow`、および区間ベースの `room` / `sky` 合成に対応する。
- [scene.json](../../../sincromisor-frontend/public/images/scenes/scene.json): 新形式で同梱「窓辺」を記述し直す。

## テスト

- 対象単体テスト: 6ファイル24テスト PASS（`scenePackage.test.ts`, `windowSun.test.ts`, `windowDayCycle.test.ts`, `sceneCatalog.test.ts`, `localSceneZip.test.ts`, `vrmScene.test.ts`）
- 型検査（`npm run typecheck`）: PASS
- Biome 検査（変更対象10ファイル）: エラー0件 PASS
- フロントエンド構造検査（`npm run tasks:check:frontend-structure`）: `warnings=0, failures=0` PASS
- コメント点検: PASS

## ドキュメント同期の要否

要。公開パッケージ仕様と作成手順が変わるため、後続タスク `task-261207022147-scene-package-docs-update` で [scene-packages.md](../../../documents/design/frontend/scene-packages.md) と [scene-packages.md](../../../documents/guides/scene-background-image.md) を同期する。
