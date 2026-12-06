# 顔の表情を保ちながら胸元と袖に落ち影を付ける

## 目的

手を胸に寄せる、頭を傾けるといった会話中の動きで、手や顎と服の間隔が伝わるシーンを追加する。[環境光を弱めた室内](../task-261206204040-scene-indoor-lighting/task.md)と光源・背景・カメラを共有し、人物への落ち影だけが異なる選択肢にする。[シーン切替の全体仕様と分担](../task-261206202451-conversation-scene-selection/task.md)。

## 実装範囲

[VRMシーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)でシーンごとに影の描画を適用・解除し、[モデルの採用・交換処理](../../../sincromisor-frontend/src/character/vrmCharacter/vrmCharacterManager.ts)で対象モデルに受影方針を適用する。袖・胸元・襟元を主な受影面にする。顔と衣服を区別できないモデルでは元の材質を生かし、顔に強い影を掛けない方を選ぶ。

## 完了条件と確認

- [ ] 同じモデル・カメラ・ポーズで2シーンを往復し、手を寄せた袖や胸元、頭の下の襟元に落ちる影を比較できる。基準は `work/private-artifacts/aoi-1.0.8-lighting/cast-shadow.png`。正面・横向き・発話中に前髪や眼鏡の影で瞳や口形が隠れない。
- [ ] 比較用の `work/aoi-1.0.8.vrm` から別の同梱VRMに交換しても方針が引き継がれる。標準室内やOBS透過に戻ったときは受影設定や材質変更が残らず、透過背景に影が浮かない。
- [ ] [キャラクター描画の設計](../../../documents/design/frontend/character/overview.md)に、接地影との違いと受影面を識別できない場合の扱いを記す。
- [ ] [窓辺](../task-261206204040-scene-window-portrait/task.md)がすでに統合されている場合は、最後の確認として、通常ページで6種類を選択でき、会話中に一巡して元のシーンへ戻れることを確認する。
