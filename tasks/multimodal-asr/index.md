# multimodal-asr タスク一覧

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## タスク一覧（自動生成 / 全 20 件）

### open（未完） — 4 件

| タスク                                                                                 | タイトル                                         | 判定 | 依存                                                                            |
| -------------------------------------------------------------------------------------- | ------------------------------------------------ | ---- | ------------------------------------------------------------------------------- |
| [task-261123214536-cpu-recognizer](./task-261123214536-cpu-recognizer/task.md)         | CPU認識器を接続し確定字幕と録音を保存する        | —    | `task-261123214536-cpu-caption-probe`                                           |
| [task-261123214537-recognizer-layouts](./task-261123214537-recognizer-layouts/task.md) | 配置に応じて認識器の起動・監視・接続先をそろえる | —    | `task-261123214536-cpu-recognizer`, `task-261123214536-mode-capabilities`       |
| [task-261123214539-select-chat-input](./task-261123214539-select-chat-input/task.md)   | 実測からチャットの構成を選び切り戻しを確かめる   | —    | `task-261123214536-gemma-audio-probe`, `task-261123214539-text-baseline`        |
| [task-261123214539-text-baseline](./task-261123214539-text-baseline/task.md)           | 現行とCPU確定文の会話品質・資源使用量を比較する  | —    | `task-261123214537-recognizer-layouts`, `task-261123215127-browser-measurement` |

### done（完了） — 8 件

| タスク                                                                                   | タイトル                                                  | 判定    | 依存                                                                           |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------- | ------------------------------------------------------------------------------ |
| [task-261123214535-comparison-inputs](./task-261123214535-comparison-inputs/task.md)     | 日本語の合成音声と照合用の正解を用意する                  | ✅ PASS | —                                                                              |
| [task-261123214536-cpu-caption-probe](./task-261123214536-cpu-caption-probe/task.md)     | CPU認識器の日本語逐次字幕を実音声入力で確かめる           | ✅ PASS | `task-261123214535-comparison-inputs`                                          |
| [task-261123214536-gemma-audio-probe](./task-261123214536-gemma-audio-probe/task.md)     | 対応する投影器でGemmaの音声理解とツール呼び出しを確かめる | ✅ PASS | `task-261123214535-comparison-inputs`                                          |
| [task-261123214536-mode-capabilities](./task-261123214536-mode-capabilities/task.md)     | 会話モードの提供可否をGoと設定画面で共有する              | ✅ PASS | —                                                                              |
| [task-261123215127-browser-measurement](./task-261123215127-browser-measurement/task.md) | 実サービスのブラウザー会話を自動再生し比較指標を採取する  | ✅ PASS | `task-261123214535-comparison-inputs`                                          |
| [task-261124000346-compare-asr-engines](./task-261124000346-compare-asr-engines/task.md) | 日本語認識の精度・処理性能・必要機材を三方式で比較する    | ✅ PASS | `task-261124000346-gemma-transcription`, `task-261123214536-cpu-caption-probe` |
| [task-261124000346-gemma-transcription](./task-261124000346-gemma-transcription/task.md) | Gemma 4の日本語文字起こしを共通音声で測る                 | ✅ PASS | `task-261123214535-comparison-inputs`                                          |
| [task-261124002926-asr-llm-memory](./task-261124002926-asr-llm-memory/task.md)           | 認識器と後段モデルが同じ機材で動く条件を測る              | ✅ PASS | `task-261124000346-compare-asr-engines`                                        |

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
