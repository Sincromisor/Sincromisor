# 通常表示の顔と背景に同じ方向からの窓明かりを表す

## 目的

通常の上半身構図で、顔と背景が同じ明るい室内にあるように見せる。現在は正面寄りの白い指向性ライトと白い環境光を使い、共通シーンに配置用の座標グリッドがある。

## 変更範囲

[通常ページのシーン初期化](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)を入口に、片側の窓を想定して[通常シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)（グリッド非表示・照明指定）、[照明](../../../sincromisor-frontend/src/character/scene/vrmLight.ts)、[背景の明暗](../../../sincromisor-frontend/src/styles/sincroBackgroundBox.css)と[画面枠の背景色](../../../sincromisor-frontend/src/styles/simple.css)を合わせる。共通CSSと共通シーンは通常ページ（`simple-vrm`）だけに室内の見え方を適用し、VRM360とLooking Glassはそれぞれの環境光・床・背景を保つ。通常ページには室内背景と配信用の透過表示を切り替える設定（後続の接地影からも参照できる状態）を設け、透過時は `#sincroBody` と `#sincroBackgroundBox` の背景を外してWebGLキャンバスを透過合成できるようにする。背景の選び方と照明を[シーン設計](../../../documents/design/frontend/character/overview.md)および[設定UI設計](../../../documents/design/frontend/setting-and-debug-ui/settings-design.md)に反映する。

今回は行わないこと: 足元の接地影（後続タスクで扱う）、VRM360とLooking Glassの照明・床・背景の変更、通常ページへのシャドウマップ導入、3Dの室内オブジェクト配置。

## 完了条件

- [x] 通常表示ではグリッドが隠れ、頬・前髪・襟の明るい側が背景の光源側とそろう。顔を少し回しても目と表情が読み取れる。
- [x] 通常ページの設定から室内背景と配信用の透過表示を切り替えられ、透過時はキャラクターを別の背景に重ねられる。VRM360とLooking Glassの表示は変わらない。

## 確認方法

同じ同梱モデル・上半身構図・姿勢の静止画で変更前後を見比べ、顔の陰影と背景の光源方向が一致して見えるかを記録する。透過表示は設定を切り替えてキャラクターの外側に別の色を置いて確認し、設定の保存・復元と通常シーンのグリッド非表示を対象テストで確認する。

## 確認結果

設定保存、ページ初期化、シーンの対象テスト12件と型検査が通った。Chromeで既定モデルの同じ上半身構図を変更前後で比較し、左上の背景と頬・前髪・襟の明るい側がそろい、少し横からも表情を読めた。通常シーンのグリッド非表示を確認した。「画面・保存」で透過を選ぶと人物の外側に下地の青緑が見え、再読込後も透過が復元された。
