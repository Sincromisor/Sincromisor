# 音声認識と後段モデルの組み合わせを評価するタスク

## 目的

NeMo＋後段モデル、Kodama＋後段モデル、Gemmaのマルチモーダル機能を同じ機材で横比較する。ASRのGPU占有を減らしてより能力の高いモデルへ資源を回す効果と、Gemmaの転写・音声直接応答の可能性を調べる。認識誤りを含む意図理解、必要な聞き返し、誤操作、字幕・履歴・保存・音声、資源と待ち時間を判断材料にする。

現行のNeMo＋E2Bは評価中の暫定既定である。既存の測定結果と実装修正は再利用するが、三系統の採否は未完了とする。[全体の比較表と完了条件](./task-261123214539-select-chat-input/task.md)・[移行設計](../../documents/migration/multimodal-asr/README.md)

## 着手順と判断

1. [候補と比較条件](./task-261126011807-resource-aware-candidates/task.md)を定め、[同時稼働](./task-261124002926-asr-llm-memory/task.md)で空いたGPU予算を活用する候補も測る。NeMoでも同じ候補が動くか対照を取る。
2. [Gemmaの転写・直接応答](./task-261126011808-gemma-multimodal-comparison/task.md)を、単体・共有・補助字幕付きの違いを含めて測る。[後段の意図理解と聞き返し](./task-261124002927-asr-llm-recovery/task.md)で各系統の代表候補と、必要な製品接続を定める。
3. CPUの[認識器](./task-261123214536-cpu-recognizer/task.md)と[配置](./task-261123214537-recognizer-layouts/task.md)は選定待ちとして再開する。Gemmaの接続も含め、必要な実装だけを改訂・起票し、ブラウザー比較の依存へ追加する。旧E2Bの直接入力実装群を一括して再開しない。
4. [計測の妥当性](./task-261126011808-browser-measurement-validity/task.md)は既存のNeMo経路で先行して確認できる。接続と計測がそろった候補を[実ブラウザー](./task-261123214539-text-baseline/task.md)で横比較する。
5. [全体の採否](./task-261123214539-select-chat-input/task.md)は、元の問いと全経路の証拠を独立評価してから閉じる。一候補の失敗、未実装、計測欠測、暫定運用の継続を比較完了へ置き換えない。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## タスク一覧（自動生成 / 全 25 件）

### open（未完） — 1 件

| タスク                                                                               | タイトル                                       | 判定 | 依存                                                                                                                                                         |
| ------------------------------------------------------------------------------------ | ---------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [task-261123214539-select-chat-input](./task-261123214539-select-chat-input/task.md) | 実測からチャットの構成を選び切り戻しを確かめる | —    | `task-261123214539-text-baseline`, `task-261124002927-asr-llm-recovery`, `task-261126011808-gemma-multimodal-comparison`, `task-261124002926-asr-llm-memory` |

### done（完了） — 16 件

| タスク                                                                                                     | タイトル                                                  | 判定    | 依存                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [task-261123214535-comparison-inputs](./task-261123214535-comparison-inputs/task.md)                       | 日本語の合成音声と照合用の正解を用意する                  | ✅ PASS | —                                                                                                                                                                                                                         |
| [task-261123214536-cpu-caption-probe](./task-261123214536-cpu-caption-probe/task.md)                       | CPU認識器の日本語逐次字幕を実音声入力で確かめる           | ✅ PASS | `task-261123214535-comparison-inputs`                                                                                                                                                                                     |
| [task-261123214536-cpu-recognizer](./task-261123214536-cpu-recognizer/task.md)                             | CPU認識器を接続し確定字幕と録音を保存する                 | ✅ PASS | `task-261124002927-asr-llm-recovery`                                                                                                                                                                                      |
| [task-261123214536-gemma-audio-probe](./task-261123214536-gemma-audio-probe/task.md)                       | 対応する投影器でGemmaの音声理解とツール呼び出しを確かめる | ✅ PASS | `task-261123214535-comparison-inputs`                                                                                                                                                                                     |
| [task-261123214536-mode-capabilities](./task-261123214536-mode-capabilities/task.md)                       | 会話モードの提供可否をGoと設定画面で共有する              | ✅ PASS | —                                                                                                                                                                                                                         |
| [task-261123214537-recognizer-layouts](./task-261123214537-recognizer-layouts/task.md)                     | 配置に応じて認識器の起動・監視・接続先をそろえる          | ✅ PASS | `task-261123214536-cpu-recognizer`, `task-261123214536-mode-capabilities`                                                                                                                                                 |
| [task-261123214539-text-baseline](./task-261123214539-text-baseline/task.md)                               | 選んだ認識器と後段モデルを実ブラウザーで確認する          | ✅ PASS | `task-261124002927-asr-llm-recovery`, `task-261126011808-browser-measurement-validity`, `task-261123215127-browser-measurement`, `task-261123214537-recognizer-layouts`, `task-261128180226-gemma-recognizer-integration` |
| [task-261123215127-browser-measurement](./task-261123215127-browser-measurement/task.md)                   | 実サービスのブラウザー会話を自動再生し比較指標を採取する  | ✅ PASS | `task-261123214535-comparison-inputs`                                                                                                                                                                                     |
| [task-261124000346-compare-asr-engines](./task-261124000346-compare-asr-engines/task.md)                   | 日本語認識の精度・処理性能・必要機材を三方式で比較する    | ✅ PASS | `task-261124000346-gemma-transcription`, `task-261123214536-cpu-caption-probe`                                                                                                                                            |
| [task-261124000346-gemma-transcription](./task-261124000346-gemma-transcription/task.md)                   | Gemma 4の日本語文字起こしを共通音声で測る                 | ✅ PASS | `task-261123214535-comparison-inputs`                                                                                                                                                                                     |
| [task-261124002926-asr-llm-memory](./task-261124002926-asr-llm-memory/task.md)                             | 認識器と後段モデルが同じ機材で動く条件を測る              | ✅ PASS | `task-261126011807-resource-aware-candidates`, `task-261124000346-compare-asr-engines`                                                                                                                                    |
| [task-261124002927-asr-llm-recovery](./task-261124002927-asr-llm-recovery/task.md)                         | 同じ認識文で後段モデルの意図理解と聞き返しを比べる        | ✅ PASS | `task-261124002926-asr-llm-memory`, `task-261126011808-gemma-multimodal-comparison`                                                                                                                                       |
| [task-261126011807-resource-aware-candidates](./task-261126011807-resource-aware-candidates/task.md)       | 三系統の資源配分に合うモデル候補と比較条件を定める        | ✅ PASS | `task-261124000346-compare-asr-engines`                                                                                                                                                                                   |
| [task-261126011808-browser-measurement-validity](./task-261126011808-browser-measurement-validity/task.md) | ブラウザー計測の音声進行と時刻対応を検証する              | ✅ PASS | `task-261123215127-browser-measurement`                                                                                                                                                                                   |
| [task-261126011808-gemma-multimodal-comparison](./task-261126011808-gemma-multimodal-comparison/task.md)   | Gemmaの転写と音声直接返答を共有構成も含めて比較する       | ✅ PASS | `task-261124002926-asr-llm-memory`, `task-261123214536-gemma-audio-probe`                                                                                                                                                 |
| [task-261128180226-gemma-recognizer-integration](./task-261128180226-gemma-recognizer-integration/task.md) | Gemma確定転写とCPU暫定字幕を既存チャットへつなぐ          | ✅ PASS | `task-261124002927-asr-llm-recovery`, `task-261123214536-cpu-recognizer`, `task-261123214537-recognizer-layouts`                                                                                                          |

### cancelled（取りやめ） — 8 件

| タスク                                                                                     | タイトル                                                     | 判定 | 依存                                                                                                                   |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------- |
| [task-261123214537-audio-context-budget](./task-261123214537-audio-context-budget/task.md) | ツール往復を含む各推論の前に文脈長を検査する                 | —    | `task-261123214537-audio-turn-memory`                                                                                  |
| [task-261123214537-audio-turn-memory](./task-261123214537-audio-turn-memory/task.md)       | 音声ターンの生成とテキスト履歴の確定を分ける                 | —    | `task-261123214536-gemma-audio-probe`                                                                                  |
| [task-261123214537-audio-turn-wire](./task-261123214537-audio-turn-wire/task.md)           | 音声発話を分割転送し確定字幕前の句を合成できる契約を追加する | —    | `task-261123214536-gemma-audio-probe`                                                                                  |
| [task-261123214538-audio-coordinator](./task-261123214538-audio-coordinator/task.md)       | 発話終端で音声を渡し字幕と返答を独立して配送する             | —    | `task-261123214537-recognizer-layouts`, `task-261123214538-audio-turn-worker`, `task-261123214538-caption-reservation` |
| [task-261123214538-audio-turn-worker](./task-261123214538-audio-turn-worker/task.md)       | 確定字幕と生成の完了を突き合わせて次の発話へ進む             | —    | `task-261123214537-audio-turn-memory`, `task-261123214537-audio-context-budget`, `task-261123214537-audio-turn-wire`   |
| [task-261123214538-caption-reservation](./task-261123214538-caption-reservation/task.md)   | 字幕の到着前に利用者の発言欄を確保する                       | —    | `task-261123214536-gemma-audio-probe`                                                                                  |
| [task-261123214539-audio-browser](./task-261123214539-audio-browser/task.md)               | 音声直接入力の字幕・ツール・返答再生をブラウザーで照合する   | —    | `task-261123214538-audio-coordinator`, `task-261123215127-browser-measurement`                                         |
| [task-261123214539-audio-comparison](./task-261123214539-audio-comparison/task.md)         | 音声直接入力の第一声と資源使用量を文字入力と比較する         | —    | `task-261123214539-text-baseline`, `task-261123214539-audio-browser`                                                   |

<!-- AUTOGEN:tasks END -->
