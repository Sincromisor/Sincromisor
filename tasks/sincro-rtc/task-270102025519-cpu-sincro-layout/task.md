# シンクロ専用の認識器配置でTinyASRへ接続する

## 背景と目的

[認識器配置](../../../sincromisor-server/sincro-rtc/internal/config/recognizer_layout.go) は `cpu-chat` でシンクロを禁止し、どの配置でも `chat` を公開する。LLMやGPUがないホストで、暫定・確定ともTinyASRで処理できるシンクロ専用の選択肢を作る。

## 完了条件

- [x] `--recognizer-layout=cpu-sincro` の通常モードは `sincro` のみとする。初回Offerは `chat` を接続生成前に422で断り、案内と `config.json` の `conversationModes` が一致する。診断・翻訳の別判定は維持する。
- [x] 初回・下流再接続とも `SpeechRecognizerCPU` を探索し、既存の認識WebSocketを使う。GPU認識器への先読み・代替を行わない。`current` と `cpu-chat` の割当は維持する。
- [x] 提供モードの意味を拡張する破壊的変更として[RTC契約](../../../documents/design/contracts/frontend-rtc.md)と[認識器配置表](../../../documents/migration/multimodal-asr/README.md)を同期し、フロントの受理と接続前判定を固定データで確認する。

## 変更範囲

[Go設定](../../../sincromisor-server/sincro-rtc/internal/config/)、[シグナリング](../../../sincromisor-server/sincro-rtc/internal/signaling/)、[下流接続](../../../sincromisor-server/sincro-rtc/internal/pipeline/client/set_lifecycle.go)、[フロントの境界](../../../sincromisor-frontend/src/features/rtc/rtcBoundarySchema.ts)を対象とする。画面の初期選択は別件。Composeでの公開は [CPU認識器だけを起動するシンクロ専用配置を追加する](../../infrastructure/task-270102025520-cpu-sincro-compose/task.md) が担う。

## 確認方法

配置表を使ったGoの設定・Offer・再接続テストと、フロントのRTC境界・接続可否の対象テストで新旧の選択結果を照合する。

## 確認結果

Goの設定・シグナリング・下流接続テスト、go vet、構造検査と全体ゲートに成功。新旧3配置で初回接続と再接続の割り当てを確認した。
