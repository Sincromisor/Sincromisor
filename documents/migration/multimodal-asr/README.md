# 音声から直接返答するチャットへの移行設計

## 目的

発話中の字幕、日本語での会話とツール実行、VOICEVOXの声と口形同期を維持しながら、チャットに必要なGPU資源とVRAMを減らす。VOICEVOXの音声合成とWebRTCの音声の符号化・復号もCPUを使う。CPUとメインメモリの割当、同時利用数を現行とそろえ、これらの処理が重なってもCPUとメモリに余裕があることを切替の条件とする。

NeMoの確定文をチャットへ渡す現行構成を基準に、同じCPU認識器を使う二案を試す。一つは辞書補正後の確定文を既存チャットへ渡す案である。もう一つは発話の終わりに元の音声をローカルのGemma 4 E2Bへ渡し、字幕の確定と並行して返答を生成する案である。どちらも発話中の字幕を必須とし、会話が確定したら利用者の発言とキャラクターの返答をテキストで履歴に保存する。以下に音声直接入力の試作設計を示す。標準構成は[三構成の測定結果](validation.md)を比較して決める。

- [旧方式と新方式のスイムレーン図](flows.html)で、発話の受付から返答の再生、履歴の確定までを比較できる。個別の図は[旧方式](current-flow.svg)と[新方式](direct-flow.svg)を参照する。
- [発話処理と履歴の確定](turn-and-memory.md)では、音声の所有者、Mastraへの入力、ツール往復、文字起こしと返答の確定条件を定める。
- [検証と切替の判断](validation.md)では、確認済みの範囲、既存経路と比較する項目、標準構成を切り替える条件を定める。

## 現行からの変更

現在のGo調停器は、SpeechExtractorが切り出した差分音声をSpeechRecognizerへ送り、認識文をTextProcessorに渡す。暫定認識は画面表示に使い、チャットの返答生成は確定認識を待つ。[現行の音声パイプライン契約](../../design/contracts/audio-pipeline-websocket.md)

音声を直接入力する場合の手順を示す。

1. Go/Pionが受けた音声について、CPU上のSilero VADとSmart Turnが発話の開始・終端を判定する。Goは同じ発話の差分PCMを蓄積しながらCPU認識器にも渡す。暫定認識が届くたびに、ブラウザーは同じ利用者メッセージの本文を差し替える。
2. 発話終端で字幕の最終認識と返答生成を並行して開始する。最終認識が届いたら画面の同じ発言を確定文に更新する。返答側は字幕の確定を待たず、TextProcessorのチャット経路からMastraへ音声を渡す。Gemmaは会話履歴のテキストと今回の音声を読み、返答本文を生成するか、ツール名と引数を返す。
3. ツールを要求した場合はMastraがStudioで公開されたツールを実行し、結果を同じターンのGemmaへ返す。TextProcessorは読み上げる本文だけを句に分ける。
4. 生成できた句からVOICEVOXで合成し、Goが返答音声とモーラをブラウザーへ届ける。利用者の発話文と最終返答がそろった時点で、次のターン用の履歴を確定する。

## 配置とモード選択

現行の既定設定 `full,chat` では、`full` プロファイルでNeMoが起動する。監視を担う `bandog` はどの配置でも `SpeechRecognizer` を必須とする。移行案では、各配置で使えるモードと認識器の対応を一か所で定める。その設定に従って認識器を起動・監視し、Goの接続先と画面で選べるモードを決める。CPU認識器にはNeMoと異なるConsulのサービス名（案は `SpeechRecognizerCPU`）を割り当てる。[既定設定](../../../examples/compose.env)・[NeMoの起動条件](../../../compose/speech-recognizer.yml)・[監視対象](../../../Docker/consul/bandog.sh)・[画面のモード選択](../../design/frontend/setting-and-debug-ui/settings-items.md)

| 配置               | 起動する認識器と監視する認識サービス   | Goが解決するサービス                                            | 利用者から見た動作                                                                                            |
| ------------------ | -------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 現行の両モード     | NeMo（`SpeechRecognizer`）             | 両モードとも `SpeechRecognizer`                                 | `chat` と `sincro` を利用できる                                                                               |
| チャット専用の試作 | CPU認識器（`SpeechRecognizerCPU`）のみ | `chat` は `SpeechRecognizerCPU`                                 | `sincro` は選択不可。保存済み設定などから要求されても、Goは接続開始時に理由を返し、画面で `chat` を選び直せる |
| 両モードの試作     | CPU認識器とNeMoの両方                  | `chat` は `SpeechRecognizerCPU`、`sincro` は `SpeechRecognizer` | どちらも選択可能。NeMoの常駐分を含めてVRAMを評価する                                                          |

NeMoを止めるとVRAM使用量がどれだけ減るかは、チャット専用配置で測る。

## リアルタイム処理の範囲

発話の終わりに音声をまとめてGemmaへ渡し、生成できた部分から返答を出力する。現行のGo/PionとMastraの標準HTTP経路を利用できる。発話確定後の音声処理で第一声が遅れることを実測で確かめた場合は、利用者が話している間に差分音声をGPUへ送る方式と比較する。

llama.cpp上流では2026年11月9日にGemma 4の逐次音声入力が統合された。採用中の `b11804` より後の機能であり、利用する場合は継続接続の占める推論枠、ツール結果の返送、切断後の履歴の復元を設計する。発話途中に言い直しがあっても、ツールの実行は発話確定後とする。利用者の割り込みでキャラクターの発声を止めるには、モデル生成の取消に加え、合成待ちとブラウザーへ渡した音声を扱う必要がある。[llama.cppの逐次入力対応](https://github.com/ggml-org/llama.cpp/pull/31965)（2026-11-23参照）

## モデルと実装後の文書

既存のローカルGemma本体と同じリビジョンから、音声入力に使う `mmproj` を追加取得・検証する。候補のQ8版は配布サイズ557 MBである。VRAMの増減は投影器・推論バッファ・会話履歴を含むGPU全体で測る。[モデルの配布ファイル](https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/tree/b4243c156154b6dca9324415f8c7ccc098b4aed1)（2026-11-23参照）・[現行のモデル取得と保存](../../design/infrastructure/storage.md)

実装採用時には、[Goと下流サービスの契約](../../design/contracts/audio-pipeline-websocket.md)、[フロントエンドのRTC契約](../../design/contracts/frontend-rtc.md)、[TextProcessor](../../design/backend/services/text-processor.md)、[AgentServer](../../design/backend/services/agent-server.md)、[Compose](../../design/infrastructure/compose.md)に確定した動作を反映する。
