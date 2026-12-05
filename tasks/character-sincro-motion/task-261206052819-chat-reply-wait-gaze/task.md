# 聞き終わりから返答までを視線でつなぐ

## 目的

通常会話で利用者が話し終えると、現在は最長1.6秒で `thinking` が終わる。考え中の視線外しも顔検出が条件なので、カメラなしで返答が遅れると聞き終わりと答え始めのつながりを表しにくい。

## 変更範囲

[対話状態の管理](../../../sincromisor-frontend/src/character/behavior/characterBehaviorState.ts)、[対話状態の判定](../../../sincromisor-frontend/src/character/behavior/characterBehaviorStateDerivation.ts)、[視線の目標](../../../sincromisor-frontend/src/character/behavior/eyeBehaviorTarget.ts)を対象にする。既存の発話終了・再開と[キャラクターの発話開始](../../../sincromisor-frontend/src/character/behavior/characterBehaviorAiSpeech.ts)を手掛かりに、視線の演出を一往復単位で管理する。待ち時間は利用者に見せる所作として扱い、応答の生成状況を推測して表示しない。返答開始・話し直し・終了・エラー・モード切替・待ち上限時間の経過時には待ちを解く。動作を[キャラクター動作設計](../../../documents/design/frontend/character/motion.md)に反映する。

今回は行わないこと: サーバーからの応答生成ステータス通知やRTC通信契約の変更、待ち状態インジケーターなどのUI追加、シンクロモードへの適用、頭部ボーンの視線外し連動。

## 完了条件

- [ ] 聞き終わりは相手に視線を残す。返答まで間が空いたときだけ一度視線を外し、答え始めには相手に戻す。短い返答待ちでは余分な視線の往復がない。
- [ ] カメラなしでも正面を相手の位置として動作する。待っている間に利用者が話し直した場合や返答がないまま上限時間を超えた場合は、待ち続けず通常状態または聞く反応に戻る。

## 確認方法

状態判定と視線目標の単体テストを追加し、合成時刻を与えて短い待ち、1.6秒を超える待ちからの返答、待ち中の話し直し、無応答時の上限解除を確認する。通常画面ではカメラを切った一往復で視線の戻りを確かめる。
