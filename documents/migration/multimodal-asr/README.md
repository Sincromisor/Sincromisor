# マルチモーダル音声認識の比較とチャットへの移行設計

## 目的

日本語を文字に起こす認識器として、NeMo、CPU 認識器、Gemma 4 E2B を比較する。まず同じ発話の正解原稿と認識文を照合し、認識処理の時間と必要な機材を測る。認識器が占有する GPU メモリを減らす目的の一つは、同じ機材でより大きな Gemma 4 や別のローカル言語モデルを後段に使うことである。実際に同時稼働できる組について、認識精度の差が意図理解・聞き返し・応答待ちにどう表れるかを比較して決める。[音声認識器の比較方法](validation.md#音声認識器の選定)

## 再評価の範囲

配布既定は **NeMoの確定文→Gemma 4 E2B Q4_0** である。これは評価中の暫定継続であり、三系統を比較し終えた採否ではない。E2B/E4Bの限定した測定は保持し、CPUで空いたGPU予算を使う強化候補と、Gemmaのマルチモーダル機能の比較を続ける。[全体の比較表と完了条件](../../../tasks/multimodal-asr/task-261123214539-select-chat-input/task.md)

[資源に合う候補](../../../tasks/multimodal-asr/task-261126011807-resource-aware-candidates/task.md)を選び、NeMo・Kodama・Gemmaを横比較する。Gemmaでは転写→テキスト応答と音声→直接応答を分け、同じ本体の共有と別モデルの併用、単体と補助字幕付きの構成を識別する。[Gemmaの比較](../../../tasks/multimodal-asr/task-261126011808-gemma-multimodal-comparison/task.md)

[品質比較の結論](../../../tasks/multimodal-asr/task-261124002927-asr-llm-recovery/task.md#再比較の結論と統合対象)から、CPU認識器と配置、および[CPU暫定字幕とGemma確定転写の統合](../../../tasks/multimodal-asr/task-261128180226-gemma-recognizer-integration/task.md)を進める。ブラウザーでは現行NeMo＋E2B、NeMo＋Q14、Kodama＋E4B/Q14、補助字幕付きGemma E4B転写＋Q14を比較する。以下の音声直接入力・配置・図は旧E2B＋CPU字幕の試作案であり、Gemma単体案を含む再評価の設計を固定するものではない。選ぶ構成の字幕・履歴・保存の担当を確認し、必要な製品接続を実装してから実ブラウザーで判断する。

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

現在切り替わるのは会話モードの提供可否である。CPU認識器の起動・監視と、Goから実際にその認識器を呼ぶ処理は未実装であり、対応タスクは比較待ちである。配布構成で会話するときは `current` を使う。

### 認識器の起動・監視への受け渡し

以下はCPU構成を選んだ場合に具体化する参考案である。

現行の [NeMo](../../../compose/speech-recognizer.yml) は `full` と `backend` の両方で起動する。試作配置の導入時には、両認識サービスの `profiles` を次のファイルから継承する。NeMo は `extends.service: ${SINCRO_RECOGNIZER_LAYOUT:-current}-nemo`、CPU は末尾を `-cpu` として参照する。サービス本体に付いている `full` と `backend` は継承先へ移す。残すとプロファイルが結合され、チャット専用でもNeMoが起動する。

```yaml
# 認識サービスの extends.file から参照する配置別の定義案
services:
    current-nemo: &enabled { profiles: [full, backend] }
    current-cpu: &disabled { profiles: [asr-inactive] }
    cpu-chat-nemo: *disabled
    cpu-chat-cpu: *enabled
    hybrid-nemo: *enabled
    hybrid-cpu: *enabled
```

利用者はホストの役割に応じて既存の `COMPOSE_PROFILES` を指定する。認識器用に有効化する追加プロファイルはない。`asr-inactive` は通常起動に含めない内部用の値である。分散配置では各ホストに同じ配置値を渡す。[監視プロセス](../../../Docker/consul/bandog.sh)には `SINCRO_RECOGNIZER_LAYOUT` を環境変数で渡し、上表のサービス名を重複を除いて必須監視する。

配布用設定とこの継承案を組み合わせ、CPUの定義を構成検査用の仮サービスに置き換えて `docker compose config` を確認した。表は各プロファイルで選ばれた認識サービスを示す。抽出・合成・保存・Consulを含むその他のサービス集合は、同じホスト役割の現行構成と一致した。

| 配置値     | `full,chat`             | `backend,chat`          | `rtc` |
| ---------- | ----------------------- | ----------------------- | ----- |
| `current`  | `speech-recognizer`     | `speech-recognizer`     | なし  |
| `cpu-chat` | `speech-recognizer-cpu` | `speech-recognizer-cpu` | なし  |
| `hybrid`   | 両方                    | 両方                    | なし  |

Goを含む構成では起動引数、監視を含む構成では監視用の環境変数にも各行と同じ配置値が展開された。CPUサービスと監視処理を実装した段階で、Consulへの登録・実接続と照合する。NeMo停止によるVRAMの削減はチャット専用配置で測り、両モードの試作では常駐するNeMoも含めて測る。

## リアルタイム処理の範囲

試作には現行のGo/PionとMastraの標準HTTP経路を使う。システムが発話の終端を判定した時点で音声をまとめてGemmaへ渡し、生成できた部分から返答を出力する。Mastraからモデルへの音声転送とツール往復は模擬モデルで確認した。[会話試験の結果](validation.md#会話経路で確認した結果)に基づき、旧E2B設定での直接返答案は見送った。現在は候補と条件を再選定し、転写を経由する案と直接返答する案の両方を評価する。

第一声までの時間は、利用者の最後の有声音からシステムが発話の終端を判定するまでと、その判定からブラウザーで返答の再生が始まるまでに分けて測る。後者の待ち時間の主な原因が音声の一括処理にあると分かった場合は、発話中から音声を順次GPUへ送る方式と比較する。

llama.cpp上流では2026年11月9日にGemma 4の逐次音声入力が統合された。採用中の `b11804` より後の機能であり、利用する場合は継続接続の占める推論枠、ツール結果の返送、切断後の履歴の復元を設計する。[llama.cppの逐次入力対応](https://github.com/ggml-org/llama.cpp/pull/31965)（2026-11-23参照）

発話途中の言い直しを反映できるよう、逐次入力でもMastraがツールを実行するのは、システムが利用者の発話の終端を判定した後とする。利用者の割り込みでキャラクターの発声を止めるには、生成中の返答を取り消し、合成を待っている句を破棄する必要がある。すでにブラウザーに届いた返答音声も、再生中なら停止し、再生待ちなら破棄する。

## モデルと実装後の文書

ローカルで使っているGemma本体と同じリビジョンから、音声入力用の投影器（`mmproj`）を追加で取得し、動作を確認する。候補としている投影器のQ8版は配布ファイルのサイズが557 MBである。VRAM使用量の増減は、投影器・推論バッファ・会話履歴を含めてGPU全体で測る。[モデルの配布ファイル](https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/tree/b4243c156154b6dca9324415f8c7ccc098b4aed1)（2026-11-23参照）・[現行のモデル取得と保存](../../design/infrastructure/storage.md)

実装採用時には、[Goと下流サービスの契約](../../design/contracts/audio-pipeline-websocket.md)、[フロントエンドのRTC契約](../../design/contracts/frontend-rtc.md)、[TextProcessor](../../design/backend/services/text-processor.md)、[AgentServer](../../design/backend/services/agent-server.md)、[Compose](../../design/infrastructure/compose.md)に確定した動作を反映する。
