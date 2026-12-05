# 通常会話の胸と肩に呼吸を加える

## 目的

カメラを使わず会話を待っている間も、胸元に小さな呼吸が見えるようにする。通常会話は身体追跡を無効にするため、現在の最終姿勢では体幹と肩が毎フレーム基準回転に戻る。呼吸の計算と振幅の設定はすでにある。

## 変更範囲

[既存の体幹・肩の計算](../../../sincromisor-frontend/src/character/vrmCharacter/characterMotionTorsoComposerLayer.ts)から呼吸に必要な回転差分を再利用し、[本番の姿勢合成](../../../sincromisor-frontend/src/character/runtime/sincroVrmPoseComposerLayers.ts)へ組み込む。VRMノードは合成入力へ持ち込まず、`owned_bone_conflict` 警告を増やさない形で合成する。描画時刻で呼吸を進め、既存の動作強度（`characterMotionScale` と `motionPolicy.idleMotionScale`）を[毎フレームの最終姿勢適用](../../../sincromisor-frontend/src/character/vrmCharacter/vrmCharacterManager.ts)経由で反映する。VRMへの書き込みは引き続き `vrmCharacterManager.ts` に集約し、適用モードと部位を[キャラクター動作設計](../../../documents/design/frontend/character/motion.md)に反映する。

今回は行わないこと: 傾聴・うなずき動作（後続タスクで扱う）、腕・脚の待機動作追加、AI発話ジェスチャーの体幹統合、シンクロモードへの呼吸追加。

## 完了条件

- [x] `/simple-vrm/?talkMode=chat` でカメラを切って待機すると、胸と肩が緩やかに上下し、腕は休めた姿勢を保つ。
- [x] シンクロモードでは、追跡中も入力を失ったときも既存の姿勢合成規則が適用され、新たな `owned_bone_conflict` 警告を増やさない。

## 確認方法

異なる描画時刻で、追跡入力のない通常会話の最終姿勢に呼吸の差が出ること、動作強度が反映されること、シンクロモードで既存の姿勢合成と警告件数を維持することを対象テストで確認する。既定モデルの初期構図で一呼吸を見て、胸元に動きが読めるかを記録する。

## 確認結果

Chromeでカメラを切り、既定モデルの初期構図を4.2秒の一周期で比較した。肩の輪郭と襟が小さく動き、腕は下ろしたままだった。姿勢合成と体幹の対象テスト14件、型検査が通った。通常会話での強度ゼロ、シンクロの休止・追跡姿勢と警告を確認した。
