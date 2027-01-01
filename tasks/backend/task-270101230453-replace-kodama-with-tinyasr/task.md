# CPU音声認識をKodamaからTinyASRへ置き換える

## 背景・目的

現行の [CPU認識器](../../../documents/design/backend/services/speech-recognizer.md#cpu認識と共通処理) はKodamaをONNX Runtimeで実行し、複数の演算スレッドとモデル重みの常駐メモリーを必要とする。音声認識の資源消費を削減し、2 vCPU・2 GB程度の小規模な機材でシンクロモードを提供するための前段階として、CPU認識エンジンをTinyASRへ置き換える。

[TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR)（2027-01-01参照）の日本語INT4モデルを用いた代表音声の比較では、省CPU設定の1スレッド実行でKodamaに比べCPU時間とピークRSSの削減を確認した。

## 分割先

ネイティブ資材の準備、単独CPUサービスの統合、GPU版CPU暫定認識の統合と撤去では確認する対象が異なる。実装・検証を個別に完了できる3タスクに分割する。

| 順序 | タスク                                                                                           | 完了時に得られる状態                                                       |
| ---: | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
|    1 | [TinyASRの固定資材とネイティブ逐次認識基盤](../task-270101231307-tinyasr-native-runtime/task.md) | 固定版のネイティブライブラリをPythonから実モデル単体で利用できる。         |
|    2 | [CPU音声認識サービスの切り替え](../task-270101231310-tinyasr-cpu-service/task.md)                | CPU単独認識をTinyASRで利用でき、既存の通信契約と配布イメージで確認できる。 |
|    3 | [GPU版CPU暫定認識の移行とKodama撤去](../task-270101231313-tinyasr-gpu-partial/task.md)           | GPU版のCPU暫定認識も共通TinyASR実装を使い、Kodamaへの依存が解消される。    |

各タスクは直前のタスクに依存する。全3タスクの完了をもって、このタスクの目的を満たす。

CPUでシンクロモードを選択できる配置の追加、SpeechExtractorの置き換え、小規模VPS向けのサービス構成変更、GPU確定認識のモデル変更は別の作業範囲とする。
