# 音声認識結果と録音の保存先を選択可能にする

## 背景と目的

録音と認識結果の保存は合成キャッシュとは独立している。音声を残さない運用やローカル保存だけの利用を選べるようにする。

## 完了条件

- [x] `SINCRO_RECOGNIZER_STORAGE=off|local|s3|both` をCPU・GPU両サービスで共用する。未指定時は既存の保存先設定を尊重し、明示した保存先の設定不足は診断できる。運用ログの本文設定とは独立させる。
- [x] `off` は保存枠の予約・所有コピー・符号化・書込みを省く。`local` はS3を探索せず、`s3` はローカル録音を作らない。`both` は両方に保存し、片方の失敗で他方の保存や認識を妨げない。
- [x] 認識内容や辞書補正を変えず、有効な保存先では確定発話ごとに一度だけ引き渡す。切替で既存録音やバケットを削除しない。

## 変更範囲

[共通認識処理](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/)の実行器・保存処理、[CPU版](../../../sincromisor-server/speech-recognizer-cpu/src/speech_recognizer_cpu/process.py)と[GPU版](../../../sincromisor-server/speech-recognizer-nemo/SpeechRecognizerNemoProcess.py)の起動設定。`examples/env/speech.env`、`compose/speech-recognizer*.yml`、[保存設計](../../../documents/design/infrastructure/storage.md)と[認識設計](../../../documents/design/backend/services/speech-recognizer.md)を同期する。Composeの起動依存は [認識保存と合成キャッシュを使わない構成の起動依存を外す](../../infrastructure/task-270102025521-optional-speech-storage/task.md)。

## 確認方法

両設定の解釈と、共通実行器に暫定・確定を渡した際の保存先別の呼出回数を確認する。`off` と `local` はS3未登録で試す。

## 確認結果

CPU・GPU設定と共通実行器の125テスト、保存先案内の表示テスト、Ruff、型検査、構造検査を通過した。両サービスで off を読み取り、保存先ごとの確定時の書き込みとS3探索の回数を確認した。Composeの認証依存は後続タスクで扱う。
