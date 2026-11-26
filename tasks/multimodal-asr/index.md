# 音声認識と後段モデルの組み合わせを評価するタスク

## 目的

音声認識が使う GPU メモリを減らし、同じ機材でより能力の高い後段モデルを動かしたときに、会話全体が改善するかを調べる。認識誤りが少し増える組も候補に含め、実際の確定文で意図を保てるか、必要なときに聞き返せるかを確かめる。現行の基準は GPU 版 NeMo と返答用 Gemma 4 E2B の組である。[移行設計](../../documents/migration/multimodal-asr/README.md)

## 着手順と判断

1. **認識器の測定結果を使う。** 完了済みの[Gemma 4 E2B の文字起こし](./task-261124000346-gemma-transcription/task.md)と[三方式の比較](./task-261124000346-compare-asr-engines/task.md)にある NeMo、CPU 認識器、E2B の認識文、認識精度、遅延、資源使用量を再利用する。
2. **空いた容量の使い道を確かめる。** [認識器と後段モデルの同時稼働](./task-261124002926-asr-llm-memory/task.md)を再開する。最初の追加候補は Gemma 4 E4B とし、履歴・ツールを含む条件で実際の組のピーク VRAM と待ち時間を現行と比べる。Gemma 3n の旧試行は参考結果に留める。
3. **組み込む組を決める。** [同一の認識文を使った後段の比較](./task-261124002927-asr-llm-recovery/task.md)で、誤認識の回復、適切な聞き返し、誤実行と応答時間を照合する。資源面の利点と会話への効果が見えた組だけを製品統合へ進める。現行継続も選べる。
4. **選んだ組を確認する。** CPU が確定文を供給する場合は[認識・保存](./task-261123214536-cpu-recognizer/task.md)と[配置・監視](./task-261123214537-recognizer-layouts/task.md)を結合試験につなぐ。他の組は選んだ経路に必要な接続だけを実装する。[実ブラウザー確認](./task-261123214539-text-baseline/task.md)の後に[配布と切り戻し](./task-261123214539-select-chat-input/task.md)を判断する。

資材不足などで追加候補を測定できない間は評価を未完了に保つ。現行継続は暫定の運用判断であり、後段強化の比較が終わった根拠にはしない。

## 既にある成果と見送りの範囲

[共通の合成音声](./task-261123214535-comparison-inputs/task.md)、[CPU 字幕の再生試験](./task-261123214536-cpu-caption-probe/task.md)、[ブラウザー計測](./task-261123215127-browser-measurement/task.md)を再利用する。[配置によるモード選択](./task-261123214536-mode-capabilities/task.md)は実装済みである。

取りやめた8件は、[E2B が音声から直接返答する会話試験](./task-261123214536-gemma-audio-probe/task.md)に続く実装・評価である。E2B に音声を文字起こしさせ、別モデルが認識文を読んで応答する組の採否は未判定である。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## タスク一覧（自動生成 / 全 23 件）

### done（完了） — 13 件

| タスク                                                                                                     | タイトル                                                  | 判定    | 依存                                                                           |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------- | ------------------------------------------------------------------------------ |
| [task-261123214535-comparison-inputs](./task-261123214535-comparison-inputs/task.md)                       | 日本語の合成音声と照合用の正解を用意する                  | ✅ PASS | —                                                                              |
| [task-261123214536-cpu-caption-probe](./task-261123214536-cpu-caption-probe/task.md)                       | CPU認識器の日本語逐次字幕を実音声入力で確かめる           | ✅ PASS | `task-261123214535-comparison-inputs`                                          |
| [task-261123214536-gemma-audio-probe](./task-261123214536-gemma-audio-probe/task.md)                       | 対応する投影器でGemmaの音声理解とツール呼び出しを確かめる | ✅ PASS | `task-261123214535-comparison-inputs`                                          |
| [task-261123214536-mode-capabilities](./task-261123214536-mode-capabilities/task.md)                       | 会話モードの提供可否をGoと設定画面で共有する              | ✅ PASS | —                                                                              |
| [task-261123214539-select-chat-input](./task-261123214539-select-chat-input/task.md)                       | 実測からチャットの構成を選び切り戻しを確かめる            | ✅ PASS | `task-261123214539-text-baseline`                                              |
| [task-261123214539-text-baseline](./task-261123214539-text-baseline/task.md)                               | 選んだ認識器と後段モデルを実ブラウザーで確認する          | ✅ PASS | `task-261124002927-asr-llm-recovery`, `task-261123215127-browser-measurement`  |
| [task-261123215127-browser-measurement](./task-261123215127-browser-measurement/task.md)                   | 実サービスのブラウザー会話を自動再生し比較指標を採取する  | ✅ PASS | `task-261123214535-comparison-inputs`                                          |
| [task-261124000346-compare-asr-engines](./task-261124000346-compare-asr-engines/task.md)                   | 日本語認識の精度・処理性能・必要機材を三方式で比較する    | ✅ PASS | `task-261124000346-gemma-transcription`, `task-261123214536-cpu-caption-probe` |
| [task-261124000346-gemma-transcription](./task-261124000346-gemma-transcription/task.md)                   | Gemma 4の日本語文字起こしを共通音声で測る                 | ✅ PASS | `task-261123214535-comparison-inputs`                                          |
| [task-261124002926-asr-llm-memory](./task-261124002926-asr-llm-memory/task.md)                             | 認識器と後段モデルが同じ機材で動く条件を測る              | ✅ PASS | `task-261124000346-compare-asr-engines`                                        |
| [task-261124002927-asr-llm-recovery](./task-261124002927-asr-llm-recovery/task.md)                         | 同じ認識文で後段モデルの意図理解と聞き返しを比べる        | ✅ PASS | `task-261124002926-asr-llm-memory`                                             |
| [task-261126011807-resource-aware-candidates](./task-261126011807-resource-aware-candidates/task.md)       | 三系統の資源配分に合うモデル候補と比較条件を定める        | ✅ PASS | `task-261124000346-compare-asr-engines`                                        |
| [task-261126011808-browser-measurement-validity](./task-261126011808-browser-measurement-validity/task.md) | ブラウザー計測の音声進行と時刻対応を検証する              | ✅ PASS | `task-261123215127-browser-measurement`                                        |

### cancelled（取りやめ） — 10 件

| タスク                                                                                     | タイトル                                                     | 判定 | 依存                                                                                                                   |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------- |
| [task-261123214536-cpu-recognizer](./task-261123214536-cpu-recognizer/task.md)             | CPU認識器を接続し確定字幕と録音を保存する                    | —    | `task-261124002927-asr-llm-recovery`                                                                                   |
| [task-261123214537-audio-context-budget](./task-261123214537-audio-context-budget/task.md) | ツール往復を含む各推論の前に文脈長を検査する                 | —    | `task-261123214537-audio-turn-memory`                                                                                  |
| [task-261123214537-audio-turn-memory](./task-261123214537-audio-turn-memory/task.md)       | 音声ターンの生成とテキスト履歴の確定を分ける                 | —    | `task-261123214536-gemma-audio-probe`                                                                                  |
| [task-261123214537-audio-turn-wire](./task-261123214537-audio-turn-wire/task.md)           | 音声発話を分割転送し確定字幕前の句を合成できる契約を追加する | —    | `task-261123214536-gemma-audio-probe`                                                                                  |
| [task-261123214537-recognizer-layouts](./task-261123214537-recognizer-layouts/task.md)     | 配置に応じて認識器の起動・監視・接続先をそろえる             | —    | `task-261123214536-cpu-recognizer`, `task-261123214536-mode-capabilities`                                              |
| [task-261123214538-audio-coordinator](./task-261123214538-audio-coordinator/task.md)       | 発話終端で音声を渡し字幕と返答を独立して配送する             | —    | `task-261123214537-recognizer-layouts`, `task-261123214538-audio-turn-worker`, `task-261123214538-caption-reservation` |
| [task-261123214538-audio-turn-worker](./task-261123214538-audio-turn-worker/task.md)       | 確定字幕と生成の完了を突き合わせて次の発話へ進む             | —    | `task-261123214537-audio-turn-memory`, `task-261123214537-audio-context-budget`, `task-261123214537-audio-turn-wire`   |
| [task-261123214538-caption-reservation](./task-261123214538-caption-reservation/task.md)   | 字幕の到着前に利用者の発言欄を確保する                       | —    | `task-261123214536-gemma-audio-probe`                                                                                  |
| [task-261123214539-audio-browser](./task-261123214539-audio-browser/task.md)               | 音声直接入力の字幕・ツール・返答再生をブラウザーで照合する   | —    | `task-261123214538-audio-coordinator`, `task-261123215127-browser-measurement`                                         |
| [task-261123214539-audio-comparison](./task-261123214539-audio-comparison/task.md)         | 音声直接入力の第一声と資源使用量を文字入力と比較する         | —    | `task-261123214539-text-baseline`, `task-261123214539-audio-browser`                                                   |

<!-- AUTOGEN:tasks END -->
