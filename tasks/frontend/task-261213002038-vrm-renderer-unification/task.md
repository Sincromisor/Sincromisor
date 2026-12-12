# 全VRM画面の移行後に旧描画器の分岐を撤去する

## 目的

通常、動作検証、XR対応のすべての画面の移行後に、段階移行のための旧描画器・材質の分岐を取り除き、`WebGPURenderer`と`MToonNodeMaterial`へ保守対象を一本化する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[通常画面とOBSをWebGPURendererへ移行する](../task-261213002027-vrm-webgpu-main/task.md)、[動作検証画面を新しい描画器に移し再生時刻を維持する](../task-261213002027-vrm-webgpu-motion-debug/task.md)、[Looking Glassと360度動画をWebGL 2固定の新しい描画器に移行する](../task-261213002027-vrm-webgpu-xr/task.md)。

## 変更範囲と判断

[シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)、[モデル読み込み](../../../sincromisor-frontend/src/character/vrmCharacter/vrmModelLoader.ts)、[顔撮影](../../../sincromisor-frontend/src/character/vrmCharacter/vrmFacePortrait.ts)、移行中に設けた型や試験の代替実装を点検する。各移行タスクが同じ箇所を整理済みなら、その結果を確認し重複作業を避ける。

移行前の基準値は[性能計測タスク](../task-261213004347-vrm-render-metrics-baseline/task.md)で取得済みのため、実機確認タスクの完了を待たずに旧分岐を撤去し、後続の喪失復旧・解像度制御・品質制御の二重保守を避ける。実機確認で重大な差が見つかった場合は、新描画器のWebGL 2経路での修正を優先し、必要に応じて履歴から旧構成を比較再現する。

## 完了条件

- [ ] VRMの各ページと顔撮影が`WebGPURenderer`と対応する材質を使う。製品側に移行専用の従来の`WebGLRenderer`生成や旧材質判定を残さない。新描画器のWebGL 2対応とXR互換処理は維持する。
- [ ] 共通の選択処理を各入口が利用し、通常経路、OBS、XRの選択条件を[キャラクター設計](../../../documents/design/frontend/character/overview.md)と[ページ構成](../../../documents/design/frontend/pages.md)から確認できる。

## 確認方法

フロントエンドの旧描画器・材質の直接参照を検索し、残った参照の用途を確認する。型検査を含む本番ビルドと該当する入口・材質・XRの試験を通す。実機別の評価をここで繰り返さない。
