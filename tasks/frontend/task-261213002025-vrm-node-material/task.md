# VRMの読み込みと顔の陰影をMToonNodeMaterialに対応させる

## 目的

標準のMToonは新描画器でそのまま使えず、顔の陰影調整も従来の材質クラスだけを対象にしている。新しい材質でVRMを読み込み、窓辺での肌の見え方を維持する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[VRM描画の依存関係を更新して新材質の読み込みを確認する](../task-261213002025-vrm-renderer-dependencies/task.md)。

## 変更範囲と判断

[ローダー](../../../sincromisor-frontend/src/character/vrmCharacter/vrmModelLoader.ts)に[公式の材質指定](https://github.com/pixiv/three-vrm#use-with-webgpurenderer)（2026年12月13日参照）を適用し、[顔の陰影](../../../sincromisor-frontend/src/character/scene/vrmFaceShading.ts)の判定を更新する。移行期間は既存の呼び出しで標準材質を保ち、描画側から新材質を選べるようにする。アイコン撮影、影の描画、ページの本番切り替えは分ける。

## 完了条件

- [ ] `MToonMaterialLoaderPlugin`に`MToonNodeMaterial`を指定する。既存の内蔵画像取得、VRMの表情・揺れ物、頂点・骨格・モーフの最適化、および輪郭線材質の識別（`isOutline`）を維持する。
- [ ] 顔の肌だけに作者の値を基準とした陰影係数を反映し、新材質でも`shadingToonyFactor`の変更が描画へ反映される。輪郭線や他の材質に影響せず、シーン切り替えとモデル交換で係数が累積しないことと旧材質への参照を残さないことを確認する。

## 確認方法

同梱の2モデルを新材質で読み込んで実際の材質型、輪郭線識別、最適化、`vrm.update`、解放まで確認する。顔の係数を変更して戻す試験（描画反映を含む）と従来の読み込み試験を通す。
