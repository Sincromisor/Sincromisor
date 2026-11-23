# 音声から直接返答するチャットへの移行設計

## 目的

現行のチャットでは、GPU上のNeMoが日本語の発話を文字に起こし、同じGPU上のGemma 4 E2Bがその確定文を読んで返答する。移行案では、発話が終わるとGPU上のGemma 4 E2Bに音声を直接渡す。音声の理解と返答生成をGemmaが担うことで、チャット専用の配置ではNeMoを停止し、会話の質を保ちながら必要なVRAMを減らせるかを検証する。

発話中の字幕は音声直接入力でも維持する。CPUの音声認識器が字幕を逐次更新し、確定した発話文を会話履歴に使う。Gemmaは字幕の確定を待たずに元の音声から返答を生成できる。ツールの実行には引き続きMastraを使い、キャラクターの口の動きをVOICEVOXの合成音声に合わせる。

- [現行方式と試作案のスイムレーン図](flows.html)で、発話の受付から返答の再生、履歴の確定までを比較できる。個別の図は[現行方式](current-flow.svg)と[試作案](direct-flow.svg)を参照する。
- [発話処理と履歴の確定](turn-and-memory.md)では、音声の所有者、Mastraへの入力、ツール往復、文字起こしと返答の確定条件を定める。
- [検証と切替の判断](validation.md)では、まずGPU上のGemmaに確定文を渡す条件をそろえ、NeMoをCPU認識器に替えた効果を測る。次に、同じCPU認識器を使い、Gemmaに確定文を渡す場合と音声を直接渡す場合を比べる。いずれもCPUとメインメモリの割当をそろえ、音声認識がVOICEVOXの合成やWebRTCの処理と重なっても会話品質を維持できるかを確かめる。

## 現行からの変更

現在のGo調停器は、SpeechExtractorが切り出した差分音声をSpeechRecognizerへ送る。Goは暫定認識を画面に送り、認識が確定すると、同じ発言を更新するための確定文を画面に送ってからTextProcessorに渡す。[現行の音声パイプライン契約](../../design/contracts/audio-pipeline-websocket.md)

音声を直接入力する場合の手順を示す。

1. Go/Pionが受けた音声について、CPU上のSilero VADとSmart Turnが発話の開始・終端を判定する。Goは同じ発話の差分PCMを蓄積しながらCPU認識器にも渡す。暫定認識が届くたびに、ブラウザーは同じ利用者メッセージの本文を差し替える。
2. 発話の終端を検出したら、Goは字幕の確定を待たずにTextProcessorのチャット経路からMastraへ音声を渡す。Gemmaは会話履歴のテキストと今回の音声をもとに、返答本文またはツール名と引数を返す。並行してCPU認識器が字幕を確定し、ブラウザーが同じ発言の本文を更新する。
3. Gemmaがツールの実行を要求した場合、MastraはStudioで公開されたツールを実行し、結果をGemmaに返す。Gemmaはその結果を使って同じ発話への返答を続ける。TextProcessorは読み上げる本文だけを句に分ける。
4. 生成できた句からVOICEVOXで合成し、Goが返答音声とモーラをブラウザーへ届ける。利用者の発話文と最終返答がそろった時点で、次のターン用の履歴を確定する。

## 配置とモード選択

現行の既定設定 `full,chat` では、`full` プロファイルでNeMoが起動する。監視を担う `bandog` はどの配置でも `SpeechRecognizer` を必須とする。移行案では、各配置で使えるモードと認識器の対応を一か所で定める。その設定に従って認識器を起動・監視し、Goの接続先と画面で選べるモードを決める。CPU認識器にはNeMoと異なるConsulのサービス名（案は `SpeechRecognizerCPU`）を割り当てる。[既定設定](../../../examples/compose.env)・[NeMoの起動条件](../../../compose/speech-recognizer.yml)・[監視対象](../../../Docker/consul/bandog.sh)・[画面のモード選択](../../design/frontend/setting-and-debug-ui/settings-items.md)

| 配置               | 起動・監視する認識器               | Goが接続するサービス                                            | 利用できる会話モード |
| ------------------ | ---------------------------------- | --------------------------------------------------------------- | -------------------- |
| 現行の両モード     | NeMo（`SpeechRecognizer`）         | 両モードとも `SpeechRecognizer`                                 | `chat` と `sincro`   |
| チャット専用の試作 | CPU認識器（`SpeechRecognizerCPU`） | `chat` は `SpeechRecognizerCPU`                                 | `chat` のみ          |
| 両モードの試作     | CPU認識器とNeMo                    | `chat` は `SpeechRecognizerCPU`、`sincro` は `SpeechRecognizer` | `chat` と `sincro`   |

チャット専用配置では画面で `sincro` を選択できない。保存済みの設定などで `sincro` への接続を要求した場合、Goは接続を拒否して理由を返す。利用者は画面で `chat` を選び直せる。

NeMoの停止によるVRAM使用量の削減はチャット専用配置で測る。両モードを提供する配置では、`sincro` 用に常駐するNeMoの分も含めて測る。

## リアルタイム処理の範囲

試作には現行のGo/PionとMastraの標準HTTP経路を使う。システムが発話の終端を判定した時点で音声をまとめてGemmaへ渡し、生成できた部分から返答を出力する。Mastraからモデルへの音声転送とツール往復は模擬モデルで確認した。実モデルが日本語の音声を理解して返答できるかは[試作で検証する](validation.md#段階別の確認)。

第一声までの時間は、利用者の最後の有声音からシステムが発話の終端を判定するまでと、その判定からブラウザーで返答の再生が始まるまでに分けて測る。後者の待ち時間の主な原因が音声の一括処理にあると分かった場合は、発話中から音声を順次GPUへ送る方式と比較する。

llama.cpp上流では2026年11月9日にGemma 4の逐次音声入力が統合された。採用中の `b11804` より後の機能であり、利用する場合は継続接続の占める推論枠、ツール結果の返送、切断後の履歴の復元を設計する。[llama.cppの逐次入力対応](https://github.com/ggml-org/llama.cpp/pull/31965)（2026-11-23参照）

発話途中の言い直しを反映できるよう、逐次入力でもMastraがツールを実行するのは、システムが利用者の発話の終端を判定した後とする。利用者の割り込みでキャラクターの発声を止めるには、生成中の返答を取り消し、合成を待っている句を破棄する必要がある。すでにブラウザーに届いた返答音声も、再生中なら停止し、再生待ちなら破棄する。

## モデルと実装後の文書

ローカルで使っているGemma本体と同じリビジョンから、音声入力用の投影器（`mmproj`）を追加で取得し、動作を確認する。候補としている投影器のQ8版は配布ファイルのサイズが557 MBである。VRAM使用量の増減は、投影器・推論バッファ・会話履歴を含めてGPU全体で測る。[モデルの配布ファイル](https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/tree/b4243c156154b6dca9324415f8c7ccc098b4aed1)（2026-11-23参照）・[現行のモデル取得と保存](../../design/infrastructure/storage.md)

実装採用時には、[Goと下流サービスの契約](../../design/contracts/audio-pipeline-websocket.md)、[フロントエンドのRTC契約](../../design/contracts/frontend-rtc.md)、[TextProcessor](../../design/backend/services/text-processor.md)、[AgentServer](../../design/backend/services/agent-server.md)、[Compose](../../design/infrastructure/compose.md)に確定した動作を反映する。
