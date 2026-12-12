# 会話中の口の動きをテロップ受信から描画まで通して検証する

## 問題と判断根拠

[長音の維持](../task-261206052820-speech-vowel-blending/task.md)、[一音の開き方](../task-261207033357-speech-mouth-envelope/task.md)、[母音別の振れ幅](../task-261207034438-chat-speech-articulation/task.md)の確認はそれぞれの変化を捉えていたが、実際の会話で発話全体が滑らかに見えるかまでは判定できなかった。[後続の修正](../task-261207040622-chat-speech-mouth-smooth/task.md)（`920bb2752`）でカタつきが解消した現行の会話を基準とする。

[受信順の試験](../../../sincromisor-frontend/src/app/controller/__tests__/sincroRtcEcho.test.ts)は会話管理を模擬し、[口形の試験](../../../sincromisor-frontend/src/character/behavior/__tests__/faceMorphController.test.ts)は発話状態を直接与える。個別に通っても、20ミリ秒ごとの通知と描画のずれが口元へ及ぼす影響を通して確認できない。また、後者の `maxJerk` は口形の重みのフレーム間差分をもう一度差分にした量であり、加速度の変化を表す三階差分とは異なる。

## 変更範囲と完了条件

- [ ] `chat` の[テロップ受信](../../../sincromisor-frontend/src/app/controller/sincroRtcSessionController.ts)から [TalkManager](../../../sincromisor-frontend/src/features/conversation/talk/talkManager.ts)、[発話状態](../../../sincromisor-frontend/src/character/behavior/characterBehaviorState.ts)、[口形制御](../../../sincromisor-frontend/src/character/behavior/faceMorphController.ts)までをつなぐ回帰試験を追加する。送信と描画を独立した時刻で進め、最終的にモデルへ渡す母音の重みを観測する。
- [ ] [同梱の台詞](../../../sincromisor-server/sincro-rtc/assets/playback/default/synthesis.json)から[送出規則](../../../documents/design/contracts/frontend-rtc.md)に沿う短い連続発話を使う。母音切替時の一時停止や早すぎる閉鎖を検出し、遅れて届いた過去の通知で旧母音に戻らず、発話終了後は閉じることを確認する。
- [ ] 試験の変数名・コメント・[動作設計の確認手順](../../../documents/design/frontend/character/motion.md#変更時の確認)で、測定量と描画間隔を明記する。口形制御の終端の割合は目標値であり、補間後にモデルへ渡す重みとは区別する。既存の二階差分の検査を保持し、過去の比較値を算出条件が違う試験の合格基準に転用しない。
- [ ] 補間・保持時間・通信処理などの製品動作や完了済みタスクの記録は変更しない。

## 確認方法

後続の修正で使った20ミリ秒間隔のテロップと毎秒60フレームの条件を出発点に、どの境目で何を検出するかを示す。修正前の挙動を再現した対照入力または一時的な比較で、異常を見逃さないことを確認する。関連する既存の試験も通す。

会話の見た目を判定する際は、同じモデル・台詞・構図で音声とともに発話全体を連続して見て、音の境目の停止・急な開閉・音声とのずれを確認する手順を残す。自動試験で確認した範囲と、ブラウザーでの目視や実通話で確認した範囲を分けて記録する。
