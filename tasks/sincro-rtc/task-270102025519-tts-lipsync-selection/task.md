# 音声合成方式に応じて受信音声による口形同期を選ぶ

## 背景と目的

[翻訳モードの口形同期](../../../sincromisor-frontend/src/features/audio/audioLipSync/audioLipSyncController.ts)を、モーラを通知しない合成エンジンでも使いたい。テロップの欠落や遅延を根拠に実行中の方式を切り替えると口形が競合する。

## 完了条件

- [x] 配備設定 `SINCRO_SYNTHESIZER_ENGINE` からRTCが `config.json` の通常会話用 `lipSyncSource`（`mora` / `audio`）を決める。既定の `voicevox` はモーラ、`irodori` と `chibi` は受信音声。旧設定応答で項目がなければモーラを使う。翻訳は従来の音声解析、診断は従来どおりとする。
- [x] 利用者操作時の準備から受信トラックの差替え・終了まで、既存のwLipSyncと遅延再生を共用する。解析不能時も通常再生でき、二重再生・旧接続の口形を残さない。カメラ追従を維持し、音声解析時は口形を競合させない。取消時は表示状態を解除し、受信済み音声の扱いを既存契約に合わせる。
- [x] 公開JSONの破壊的変更として[RTC契約](../../../documents/design/contracts/frontend-rtc.md)、[キャラクター動作](../../../documents/design/frontend/character/motion.md)、[Compose設計](../../../documents/design/infrastructure/compose.md)に選択規則と反映時点を記す。

## 変更範囲

[設定応答](../../../sincromisor-server/sincro-rtc/internal/signaling/http_config.go)・Go設定、ルートの `examples/compose.env` と `compose/sincro-rtc.yml`、[RTC境界](../../../sincromisor-frontend/src/features/rtc/rtcBoundarySchema.ts)、[接続制御](../../../sincromisor-frontend/src/app/controller/sincroRtcSessionController.ts)、[発話状態と表情](../../../sincromisor-frontend/src/character/behavior/)が対象。合成側への設定配線は [選択した合成エンジンだけをComposeで起動する](../../infrastructure/task-270102025521-tts-compose-selection/task.md)、テロップは [モーラのない合成音声に区間単位のテロップを同期する](../../sincro-rtc/task-270102025519-tts-segment-telop/task.md) が担う。

## 確認方法

Go応答とTypeScriptの設定テストで方式を照合する。既存の受信トラック接続処理を通し、音声解析時の発話・無音、再接続、解析失敗時の単一再生を確認する。モーラと翻訳の対象テストも通す。

## 確認結果

Go の設定・シグナリング試験、go vet、フロントの型検査とテスト（1192件成功、3件スキップ）、npm run gate が成功。初回評価で指摘された再生準備と応答待ち解除を修正し再評価済み。
