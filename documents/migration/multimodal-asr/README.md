# 音声から直接返答するチャットへの移行設計

## 目的

`chat`で日本語の発話をローカルのGemma 4 E2Bへ直接渡し、文字起こしの完了を待たずにキャラクターの返答を生成する。音声認識用のNeMoと会話用のLLMを同じGPUに常駐させる要件を解消し、Mastraのツール呼び出し・会話履歴と、VOICEVOXの声・口形同期を活かす。

本書は実装前の移行案である。**確定済みの過去の対話は、利用者の発話とキャラクターの返答の両方をテキストで持つ。** 元の音声をモデルに渡せるのは、その発話を処理している間に限る。文字起こしの方式と実機で達成できる遅延・VRAMは検証して決める。

- [旧方式と新方式のスイムレーン図](flows.html)で、発話の受付から返答の再生、履歴の確定までを比較できる。個別の図は[旧方式](current-flow.svg)と[新方式](direct-flow.svg)を参照する。
- [発話処理と履歴の確定](turn-and-memory.md)では、音声の所有者、Mastraへの入力、ツール往復、文字起こしと返答の確定条件を定める。
- [検証と切替の判断](validation.md)では、確認済みの範囲、既存経路と比較する項目、標準構成を切り替える条件を定める。

## 現行からの変更

現在のGo調停器は、SpeechExtractorが切り出した差分音声をSpeechRecognizerへ送り、認識文をTextProcessorに渡す。暫定認識は画面表示に使い、チャットの返答生成は確定認識を待つ。[現行の音声パイプライン契約](../../design/contracts/audio-pipeline-websocket.md)

移行案では、次の順で処理する。

1. Go/Pionが受けた音声について、CPU上のSilero VADとSmart Turnが発話の開始・終端を判定する。Goは同じ発話の差分PCMを順番に扱う。
2. 発話が確定したら、TextProcessorのチャット経路からMastraへ音声を渡す。Gemmaは会話履歴のテキストと今回の音声を読み、返答本文を生成するか、ツール名と引数を返す。
3. ツールを要求した場合はMastraがStudioで公開されたツールを実行し、結果を同じターンのGemmaへ返す。TextProcessorは読み上げる本文だけを句に分ける。
4. 生成できた句からVOICEVOXで合成し、Goが返答音声とモーラをブラウザーへ届ける。利用者の発話文と最終返答がそろった時点で、次のターン用の履歴を確定する。

認識と生成を同じGPUモデルに担わせるのはチャットの設計である。`sincro`では発話内容そのものが必要なので、従来の認識経路を選べるようにする。VRAMを比較する構成ではチャットがNeMoの起動・Consulでの発見・接続を必要とせず、NeMoのプロセスも起動しない。同じサーバーでGPU版NeMoを別モード用に常駐させれば、その分の削減は得られない。

## リアルタイム処理の範囲

初期案は、発話終端で音声を一括入力し、返答を逐次出力する方式とする。現行のGo/PionとMastraの標準HTTP経路を利用できる。ユーザーが話している間にGPUへ差分を送り込む方式は、発話確定後の音声処理が第一声を遅らせていると実測できた場合の比較対象とする。

llama.cpp上流では2026年11月9日にGemma 4の逐次音声入力が統合された。採用中の `b11804` より後の機能であり、利用する場合は継続接続の占める推論枠、ツール結果の返送、切断後の履歴の復元を設計する。発話途中に言い直しがあっても、ツールの実行は発話確定後とする。利用者の割り込みでキャラクターの発声を止めるには、モデル生成の取消に加え、合成待ちとブラウザーへ渡した音声を扱う必要がある。[llama.cppの逐次入力対応](https://github.com/ggml-org/llama.cpp/pull/31965)（2026-11-23参照）

## モデルと実装後の文書

既存のローカルGemma本体と同じリビジョンから、音声入力に使う `mmproj` を追加取得・検証する。候補のQ8版は配布サイズ557 MBである。VRAMの増減は投影器・推論バッファ・会話履歴を含むGPU全体で測る。[モデルの配布ファイル](https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/tree/b4243c156154b6dca9324415f8c7ccc098b4aed1)（2026-11-23参照）・[現行のモデル取得と保存](../../design/infrastructure/storage.md)

実装採用時には、[Goと下流サービスの契約](../../design/contracts/audio-pipeline-websocket.md)、[フロントエンドのRTC契約](../../design/contracts/frontend-rtc.md)、[TextProcessor](../../design/backend/services/text-processor.md)、[AgentServer](../../design/backend/services/agent-server.md)、[Compose](../../design/infrastructure/compose.md)に確定した動作を反映する。
