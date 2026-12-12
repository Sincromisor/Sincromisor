# Looking Glass実機で専用画面と360度動画の立体表示を確認する

## 目的

模擬試験で確認できたのはセッションと描画領域の生成までである。移行した2ページが実機で正しい多視点表示と再開を提供できるか判断する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md#looking-glassとwebgpuの併用条件)を参照する。前提となる作業は[Looking Glassと360度動画をWebGL 2固定の新しい描画器に移行する](../task-261213002027-vrm-webgpu-xr/task.md)。

## 変更範囲と判断

[専用画面](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassVrmScene.ts)と[360度動画](../../../sincromisor-frontend/src/character/vrm360/vrm360Scene.ts)をLooking GlassとBridgeのある環境で確認する。結果は[調査報告](../../../documents/research/vrm-rendering/README.md#looking-glassとwebgpuの併用条件)に反映する。視点数設定の作り直しや独自出力の開発は含めない。

## 完了条件

- [ ] 両ページの実際の描画方式、キルトの行列数、解像度、視点数を記録する。画面に入力した設定値だけで実効値を判断しない。
- [ ] 同梱VRMの奥行きと視差の向き、表示の欠けや重複、視点操作、通常プレビューへの復帰と再開を両ページで確認する。360度ページは動画と照明が更新され続けるか確認する。
- [ ] 停止操作と出力ウィンドウを閉じた場合の復帰、次回開始での設定反映、警告の実害を記録し、表示先ごとに移行結果を判定する。

## 確認方法

同一実機と同一モデルで両ページを確認する。標準の停止とウィンドウ終了は入口を分けて確認してよい。問題があれば再現条件を記す。実機や素材が未準備の場合は解除条件を示し、模擬結果だけで完了にしない。
