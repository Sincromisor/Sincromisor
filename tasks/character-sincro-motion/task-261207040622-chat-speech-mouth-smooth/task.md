# 会話モードで発話中の口の動きのカタつきを解消する

## 原因と修正

会話モードでの発話中、口の動きが不自然にカタつく原因として、口形制御の補間方式と `telop_ch` 同期の2系統の問題があった。

1. **口形制御の折れ線補間と停止・早発クローズ**: [口形制御](../../../sincromisor-frontend/src/character/behavior/faceMorphController.ts)がモーラ切替時に `startMs = nowMs` で `attack = 0`（1フレーム停止）を毎回作り、最長48ミリ秒（短モーラでは `durationMs / 2` の約34〜36ミリ秒＝2フレーム）の線形補間と三角波 `1 - |2 * progress - 1|` を組み合わせていた。特に会話モードでは下限を頂点の7割にしていたため、無音や撥音からの立ち上がりで急開した直後に速度が約1/6へ急落し、三角波頂点での急反転・撥音での2フレーム急閉・20ミリ秒送信境界の超過による `release` 早発が重なってカタつきを生んでいた。
2. **非順序テロップと状態同期の不整合**: `telop_ch` は全モードで非順序・非再送だが、[RTCセッション制御](../../../sincromisor-frontend/src/app/controller/sincroRtcSessionController.ts)の順不同パケット破棄が `playback` に限定されていた。また[AI発話状態更新](../../../sincromisor-frontend/src/character/behavior/characterBehaviorAiSpeech.ts)で、現在モーラと一致しない `new_text: false` が母音を上書きして描画フレーム側の `TalkManager.currentMora()` と往復振動し得る状態、休止モーラの空文字が直前の母音を引きずる状態、2回目以降の発話で `currentMoraId` が食い違う状態、再バッファ後の期限延長に口形が追従できない状態があった。

修正内容:

- [口形制御](../../../sincromisor-frontend/src/character/behavior/faceMorphController.ts)を、コサイン曲線（`0.5 - 0.5 * cos(2π * progress)`）の目標値へ臨界減衰スプリング（開き36ミリ秒・閉じ40ミリ秒、厳密指数解）で時間ベース追従する方式へ改めた。切替フレームの1フレーム停止と速度の折れ曲がりをなくし、同一母音が続く長音では境目の谷を浅く（会話モード0.88、シンクロモード0.80）して上下揺れを抑えた。20ミリ秒送信境界の揺らぎを吸収する32ミリ秒の猶予を置き、再バッファ後の期限延長では残り時間からモーラ内位置を復元し、発話終了時も滑らかに閉じ切るようにした。
- [AI発話状態更新](../../../sincromisor-frontend/src/character/behavior/characterBehaviorAiSpeech.ts)、[行動状態](../../../sincromisor-frontend/src/character/behavior/characterBehaviorState.ts)、[行動状態型](../../../sincromisor-frontend/src/character/behavior/characterBehaviorTypes.ts)で `TalkManager.currentMora()` の `moraID`・期限を正本として同期し、現在モーラと一致しない `new_text: false` での母音上書きと、休止モーラでの前母音引きずりを防いだ。
- [RTCセッション制御](../../../sincromisor-frontend/src/app/controller/sincroRtcSessionController.ts)の順不同テロップ破棄を全モードへ広げた。
- 仕様を[キャラクター動作設計](../../../documents/design/frontend/character/motion.md)へ反映した。

## 確認結果

- 同梱サンプル（`synthesis.json`）の20ミリ秒テロップ列を60fpsでシミュレーション比較し、会話モードの最大加速度変化（ジャーク）が0.279から0.135へ半減し、切替時の1フレーム停止が0回になることを確認した。
- [口形制御テスト](../../../sincromisor-frontend/src/character/behavior/__tests__/faceMorphController.test.ts)、[AI発話状態テスト](../../../sincromisor-frontend/src/character/behavior/__tests__/characterBehaviorAiSpeech.test.ts)、[RTCセッションテスト](../../../sincromisor-frontend/src/app/controller/__tests__/sincroRtcEcho.test.ts)を含む対象7ファイル26件と、フロントエンド全テスト167ファイル935件が通った。
- TypeScript型検査（`npm run typecheck`）、変更対象8ファイルのBiome検査（警告0件）、フロントエンド構造検査、更新した設計文書のPrettier検査が通った。
- 実ブラウザーでの3D描画目視確認および実際のRTC通話確認は未実施。
