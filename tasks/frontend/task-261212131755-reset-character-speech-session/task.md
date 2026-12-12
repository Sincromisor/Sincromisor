# RTCセッションの切替時にキャラクターの口形と表情を解除する

## 背景

[セッション別テロップ](../task-261205230143-scope-telop-session/task.md)と[共通枠組み](../../../documents/design/frontend/app-shell.md)では、新規接続とセッション置換で口形を解除する。[TalkManager](../../../sincromisor-frontend/src/features/conversation/talk/talkManager.ts)の `beginSession` は自身のモーラを消すが、[キャラクター状態](../../../sincromisor-frontend/src/character/behavior/characterBehaviorState.ts)には切替が伝わらない。

Chromeで発話ID 0、表情コード2、母音 `a` の再生中に `beginSession` を呼んだ。直後の `update` は発話中のまま母音 `a` を返し、同じID・文字・母音の継続通知だけでも旧母音が残った。新しい接続で本文より先に同じIDの別の母音を受けると、旧表情コード2が適用された。

[発話中のカタつきの修正](../../character-sincro-motion/task-261207040622-chat-speech-mouth-smooth/task.md)で導入した同一セッション内の短い受信の途切れへの対処は維持する。切替後に古い発話を再利用することと、[口形制御](../../../sincromisor-frontend/src/character/behavior/faceMorphController.ts)で表示中の口が滑らかに閉じることは区別する。

## 変更範囲と完了条件

- [x] [受信の開始処理](../../../sincromisor-frontend/src/app/controller/sincroRtcSessionController.ts)からキャラクターまでセッション境界を伝え、[発話保持処理](../../../sincromisor-frontend/src/character/behavior/characterBehaviorAiSpeech.ts)に旧母音・期限・発話中判定・発話ID別の表情を持ち越さない。新しい先頭モーラを受け取る前に継続通知だけで以前の口形を再開しない。
- [x] 新しい発話に旧表情を適用しない。過去の字幕行は保持し、同一セッションのICE再接続では進行中の発話を維持する。通信形式や口形の補間曲線は変えない。
- [x] 旧発話の保持を解除する際に、口形の重みを一律に即時ゼロにしない。同じ接続内では、モーラ終端の猶予、再バッファ後の期限延長、遅れて届いたテロップの破棄を維持する。

## 確認方法

セッションを切り替えずに同じモーラが再開する場合を対照とし、[口形](../../../sincromisor-frontend/src/character/behavior/__tests__/faceMorphController.test.ts)と[受信順](../../../sincromisor-frontend/src/app/controller/__tests__/sincroRtcEcho.test.ts)の既存試験も通す。切替後の判定には、旧母音を目標として再び開くか、新しい発話へ旧表情が付くかを使う。閉じる途中の重みだけを失敗とはしない。

会話受信とキャラクター状態を接続したテストで上記の順序を再現する。モーラの保持期限内に切り替え、描画側の `aiSpeech` と字幕行を確認する。[表情制御](../../../sincromisor-frontend/src/character/behavior/faceEmotionController.ts)が個別に保持する表情も出力値で解除を確認する。同一セッションのICE再接続は既存のRTC試験で確認する。

## 確認結果

RTC受信から実際の会話管理・キャラクター状態・VRM表情出力までを接続した。切替直後の継続通知、本文より先に届くモーラ、同一IDの表情再生、同一描画フレームでの同母音の再開を、切替なしの場合と照合した。受信順、口形、表情、ICE再接続を含む59試験と型・構造・Biome・文書整形の検査が通過した。
