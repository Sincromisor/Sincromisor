# マルチモーダル音声認識の比較とチャットへの移行設計

## 目的

日本語を文字に起こす認識器として、NeMo、CPU 認識器、Gemma 4 E2B/E4B を比較する。まず同じ発話の正解原稿と認識文を照合し、認識処理の時間と必要な機材を測る。認識器が占有する GPU メモリを減らす目的の一つは、同じ機材でより大きな Gemma 4 や別のローカル言語モデルを後段に使うことである。実際に同時稼働できる組について、認識精度の差が意図理解・聞き返し・応答待ちにどう表れるかを比較して決める。[音声認識器の比較方法](validation.md#音声認識器の選定)

## 比較結果と実装範囲

配布既定は **DeNA版Parakeetの確定文→Gemma 4 E2B Q4_0** とする。実声の短い返事、雑音、長尺の訂正、GPU使用量を確認した[GPU認識器の採用判断](../../../tasks/multimodal-asr/task-261129024021-parakeet-capacity-decision/task.md)で認識モデルを更新した。後段モデルの選定は、先に三系統を比較した[最終判断](../../../tasks/multimodal-asr/task-261123214539-select-chat-input/task.md#選択結果)に基づく。Qwen3-14Bによる意図保持の改善は確認したが、品質と同時負荷を合わせた配布変更は採用しない。現行にも未実行の成立断言があり、継続は品質保証ではない。

[固定した12構成](../../../tasks/multimodal-asr/task-261126011807-resource-aware-candidates/comparison-plan.md)では、Gemmaの転写→文字応答と音声→直接応答、共有本体と別モデルを分けた。補助字幕付きは追加の別構成として確認した。直接応答はE2B/E4B・2生成条件で契約未達を確認し、転写経由を代表として製品へ接続した。[Gemmaの比較](../../../tasks/multimodal-asr/task-261126011808-gemma-multimodal-comparison/task.md)

CPU認識器・配置と、[CPU暫定字幕とGemma確定転写](../../../tasks/multimodal-asr/task-261128180226-gemma-recognizer-integration/task.md)は実装済みである。[実ブラウザー比較](../../../tasks/multimodal-asr/task-261123214539-text-baseline/task.md)で、NeMo＋E2B/Q14、Kodama＋E4B/Q14、補助字幕付きGemma E4B転写＋Q14を、字幕・履歴・録音・実ツール・合成と再生まで確認した。初期化・キャッシュ条件、欠測と採用原本を分け、無効試行をモデルの不適格へ数えていない。

以下の音声直接入力・図は旧E2B＋CPU字幕の試作案として保持する。実装済みのGemma経路は専用サービスによる確定転写であり、この直接入力案を製品採用したものではない。

## 音声から直接返答するチャットの試作案

現行のチャットでは、GPU上のNeMoが日本語の発話を文字に起こし、同じGPU上のGemma 4 E2Bがその確定文を読んで返答する。移行案では、発話が終わるとGPU上のGemma 4 E2Bに音声を直接渡す。音声の理解と返答生成をGemmaが担うことで、チャット専用の配置ではNeMoを停止し、会話の質を保ちながら必要なVRAMを減らせるかを検証する。

発話中の字幕は音声直接入力でも維持する。CPUの音声認識器が字幕を逐次更新し、確定した発話文を会話履歴に使う。Gemmaは字幕の確定を待たずに元の音声から返答を生成できる。ツールの実行には引き続きMastraを使い、キャラクターの口の動きをVOICEVOXの合成音声に合わせる。

- [現行方式と試作案のスイムレーン図](flows.html)で、発話の受付から返答の再生、履歴の確定までを比較できる。個別の図は[現行方式](current-flow.svg)と[試作案](direct-flow.svg)を参照する。
- [発話処理と履歴の確定](turn-and-memory.md)では、音声の所有者、Mastraへの入力、ツール往復、文字起こしと返答の確定条件を定める。
- [検証と切替の判断](validation.md)では、まずGPU上のGemmaに確定文を渡す条件をそろえ、NeMoをCPU認識器に替えた効果を測る。次に、同じCPU認識器を使い、Gemmaに確定文を渡す場合と音声を直接渡す場合を比べる。いずれもCPUとメインメモリの割当をそろえ、音声認識がVOICEVOXの合成やWebRTCの処理と重なっても会話品質を維持できるかを確かめる。

合成音声での精度・応答時間と後段に渡す確定文は[三方式の比較結果](../../../tasks/multimodal-asr/task-261124000346-compare-asr-engines/task.md#確認結果)に記録した。

## 現行からの変更

現在のGo調停器は、SpeechExtractorが切り出した差分音声をSpeechRecognizerへ送る。Goは暫定認識を画面に送り、認識が確定すると、同じ発言を更新するための確定文を画面に送ってからTextProcessorに渡す。[現行の音声パイプライン契約](../../design/contracts/audio-pipeline-websocket.md)

音声を直接入力する場合の手順を示す。

1. Go/Pionが受けた音声について、CPU上のSilero VADとSmart Turnが発話の開始・終端を判定する。Goは同じ発話の差分PCMを蓄積しながらCPU認識器にも渡す。暫定認識が届くたびに、ブラウザーは同じ利用者メッセージの本文を差し替える。
2. 発話の終端を検出したら、Goは字幕の確定を待たずにTextProcessorのチャット経路からMastraへ音声を渡す。Gemmaは会話履歴のテキストと今回の音声をもとに、返答本文またはツール名と引数を返す。並行してCPU認識器が字幕を確定し、ブラウザーが同じ発言の本文を更新する。
3. Gemmaがツールの実行を要求した場合、MastraはStudioで公開されたツールを実行し、結果をGemmaに返す。Gemmaはその結果を使って同じ発話への返答を続ける。TextProcessorは読み上げる本文だけを句に分ける。
4. 生成できた句からVOICEVOXで合成し、Goが返答音声とモーラをブラウザーへ届ける。利用者の発話文と最終返答がそろった時点で、次のターン用の履歴を確定する。

## 配置とモード選択

配布設定の `SINCRO_RECOGNIZER_LAYOUT` を [Goの起動引数](../../../compose/sincro-rtc.yml) `--recognizer-layout` に渡す。未設定時は `current` を使う。Goは配置ごとの認識器の割り当てから会話モードの候補を返し、新規接続も同じ割り当てで検査する。設定画面はGoから候補を取得する。[既定設定](../../../examples/compose.env)・[フロントとのRTC契約](../../design/contracts/frontend-rtc.md)・[設定画面](../../design/frontend/setting-and-debug-ui/settings-items.md)

| 配置値                         | 提供する会話モード | モードごとの認識器（Consulサービス名）                          |
| ------------------------------ | ------------------ | --------------------------------------------------------------- |
| `current`（現行）              | `chat`、`sincro`   | ともに `SpeechRecognizer`（NeMo）                               |
| `cpu-chat`（チャット専用試作） | `chat`             | `SpeechRecognizerCPU`                                           |
| `hybrid`（両モード試作）       | `chat`、`sincro`   | `chat` は `SpeechRecognizerCPU`、`sincro` は `SpeechRecognizer` |

`gemma-chat`は`chat`だけを提供し、探索先を`SpeechRecognizerGemma`に固定する。同サービスのKodama暫定字幕とGemma E4B確定転写を使い、確定文以降は既存の文字応答経路へ接続する。専用転写LLMと返答LLMは分離する。[実装契約](../../design/backend/services/speech-recognizer.md#gemma確定転写とcpu暫定字幕)を正本とし、上記の旧直接入力案と区別する。

### 認識器の起動・監視への受け渡し

起動・監視・実接続も上表に従う。Composeは各認識サービスの定義を保持し、配置ごとの`!override`で
選択した認識器と専用Consulエージェントだけを`full` / `backend`へ含める。
設定例、分散時の公開先、旧配置の停止方法は[Compose設計](../../design/infrastructure/compose.md#認識器の配置)を参照する。
分散配置では各ホストに同じ配置値を渡す。CPU・Gemmaが不在の場合はNeMoへ代替接続せず、接続・監視とも失敗とする。
[Consul設計](../../design/infrastructure/consul.md#認識器の探索)に登録・探索・監視の契約を定める。

NeMo停止による資源の変化はチャット専用配置で測り、両モードの試作では常駐するNeMoも含めて測る。

## リアルタイム処理の範囲

試作には現行のGo/PionとMastraの標準HTTP経路を使う。システムが発話の終端を判定した時点で音声をまとめてGemmaへ渡し、生成できた部分から返答を出力する。Mastraからモデルへの音声転送とツール往復は模擬モデルで確認した。[会話試験の結果](validation.md#会話経路で確認した結果)に基づき、旧E2B設定での直接返答案は見送った。再比較でも転写経由と直接返答を分け、固定条件での直接返答は採用を見送った。転写経由の製品接続は上記の実装範囲を参照する。

第一声までの時間は、利用者の最後の有声音からシステムが発話の終端を判定するまでと、その判定からブラウザーで返答の再生が始まるまでに分けて測る。後者の待ち時間の主な原因が音声の一括処理にあると分かった場合は、発話中から音声を順次GPUへ送る方式と比較する。

llama.cpp上流では2026年11月9日にGemma 4の逐次音声入力が統合された。採用中の `b11804` より後の機能であり、利用する場合は継続接続の占める推論枠、ツール結果の返送、切断後の履歴の復元を設計する。[llama.cppの逐次入力対応](https://github.com/ggml-org/llama.cpp/pull/31965)（2026-11-23参照）

発話途中の言い直しを反映できるよう、逐次入力でもMastraがツールを実行するのは、システムが利用者の発話の終端を判定した後とする。利用者の割り込みでキャラクターの発声を止めるには、生成中の返答を取り消し、合成を待っている句を破棄する必要がある。すでにブラウザーに届いた返答音声も、再生中なら停止し、再生待ちなら破棄する。

## モデルと実装契約

返答モデルは、登録済みの固定版・量子化・SHA-256とAPI別名の組で選択する。Gemma確定転写には専用の本体・対応投影器を使い、返答側のモデルと混同しない。任意ファイル指定から登録済み資材へ制限した設定上の非互換と選択方法は[モデル取得・保存](../../design/infrastructure/storage.md)と[Compose](../../design/infrastructure/compose.md)を参照する。

現在の動作は[Goと下流サービス](../../design/contracts/audio-pipeline-websocket.md)、[フロントエンドのRTC](../../design/contracts/frontend-rtc.md)、[認識サービス](../../design/backend/services/speech-recognizer.md)、[TextProcessor](../../design/backend/services/text-processor.md)、[AgentServer](../../design/backend/services/agent-server.md)に反映済みである。
