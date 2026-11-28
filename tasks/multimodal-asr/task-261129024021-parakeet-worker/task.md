# 累積音声をTDTで認識するParakeetワーカーを追加する

## 目的

[比較用のTDT復号処理](../../../utils/asr-comparison/parakeet_trial.py)を製品の[認識ワーカーの契約](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_worker.py)に合わせる。検証済みのローカル `.nemo` を受け取る形で実装し、[資材の準備](../task-261129024020-parakeet-model-cache/task.md)と並行して着手できる。

## 変更範囲と完了条件

- [x] GPU認識サービス内にParakeetワーカーを追加し、固定版の重みをGPU上に一度読み込み、TDTで復号する。共通の接続処理が渡す累積16 kHzモノラルint16 PCMを要求ごとに一度だけ正規化し、暫定・確定とも全文を返す。比較用コードの差分連結をここで重ねない。
- [x] [既存の応答契約](../../../documents/design/contracts/audio-pipeline-websocket.md)に従い、発話・通番・確定状態などを引き継ぐ。本文に対応するスコアは `nil` とし、空文も一件の正常応答として返す。推論例外は失敗として共通実行器へ渡す。
- [x] 有効時は確定文だけに[共通の固有名詞辞書補正](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_post_processor.py)を適用し、確定音声・結果・補正記録の保存は既存の処理へ委ねる。ReazonSpeech固有の候補再探索の設定検査は[モデル選択タスク](../task-261129024021-parakeet-selection/task.md)で扱う。

## 確認方法

同一発話の暫定→確定と次発話を通し、累積音声の重複、前発話の混入、空文と例外、確定時の辞書補正を対象試験で確認する。[先行比較](../task-261129021358-compare-nemo-parakeet-asr/task.md)と同じ実重みで短い発話を一度GPU認識し、TDT選択と結果形式を確認する。

## 確認結果

先行比較の2.25秒の質問を固定重みでGPU認識した。TDTの持続時間候補は0〜4、確定応答は14文字の全文1件でスコアは欠測だった。対象試験では累積PCMの値・型、次発話との分離、識別子、暫定の空文、確定時だけの辞書補正と保存用記録、例外伝播を照合した。Ruffとtyを通過した。
