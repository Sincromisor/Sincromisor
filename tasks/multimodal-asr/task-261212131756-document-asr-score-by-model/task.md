# 音声認識スコアの欠測条件をモデル別に通信契約へ反映する

## 背景

[WebSocket契約の認識スコアの欠測](../../../documents/design/contracts/audio-pipeline-websocket.md#認識スコアの欠測)は「NeMoは従来の数値」と説明している。[GPU認識サービス](../../../documents/design/backend/services/speech-recognizer.md)は同じNeMo上で2種類のモデルを選べる。[配布既定](../../../examples/compose.env)のParakeetは[実装タスク](../task-261129024021-parakeet-worker/task.md)どおりに数値を内部の採否判断だけに使い、応答には欠測値を返す。現状の契約文だけでは、既定のGPU経路で数値を期待するおそれがある。

## 変更範囲と完了条件

- [x] 通信契約の該当節に、GPUの `parakeet` は空文・辞書補正後も含め `nil`、`nemo` のReazonSpeechは数値と明記する。KodamaとGemma確定転写の欠測も区別できるようにする。
- [x] MessagePackの `nil`、保存JSONの `null`、数値の0の違いを保つ。文書の訂正に限り、認識処理、設定、通信形式や過去の評価結果は変えない。

## 確認方法

[Parakeet](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/parakeet_worker.py)と[共通のGPU認識処理](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_recognition.py)、[Kodama](../../../sincromisor-server/speech-recognizer-cpu/src/speech_recognizer_cpu/worker.py)、[Gemma](../../../sincromisor-server/speech-recognizer-gemma/src/speech_recognizer_gemma/execution.py)の応答生成と[Go側の欠測・0の試験](../../../sincromisor-server/sincro-rtc/internal/pipeline/protocol/msgpack_fixture_test.go)を照合する。

## 確認結果

Parakeetの応答時の欠測への変換、GPU共通処理、Kodama、Gemmaの転写結果を照合した。Goの `go test ./internal/pipeline/protocol -run 'Test.*[Ff]ixture'` で欠測と0の区別を確認し、文書の整形検査も通過した。認識処理と通信形式に変更はない。
