# CPU音声認識サービスをTinyASRへ切り替える

## 背景・目的

[先行タスク](../task-270101231307-tinyasr-native-runtime/task.md) で用意したTinyASRの逐次認識基盤を既存の `speech-recognizer-cpu` サービスへ組み込み、CPU単独認識の資源消費を抑える。既存の入力・辞書補正・保存・通信契約を再利用する。

## 完了条件

- [ ] CPUサービスの暫定・確定認識を先行タスクのTinyASR実装へ切り替える。累積PCMから未処理の末尾だけを差分投入し、結合要求や通番の飛びでも二重投入しない。確定文と暫定の全文仮説、欠測スコアを既存の結果形式で返す。
- [ ] 発話終端はSpeechExtractorの `confirmed=True` に従い、残りの差分を処理してネイティブ側を確定する。辞書補正と全PCMの一回保存を既存処理に委ねる。発話確定・切断・失敗時は接続固有の状態を解放し、サービス終了では実行器の回収後に共有モデルを解放する。
- [ ] CPU版イメージのビルド時にTinyASRの固定資材とライブラリを自動準備し、起動時の取得を必要としない。CPU版イメージからKodamaのモデル資材を外す。モデルディレクトリ・スレッド数・確定探索幅の設定を検証し、欠落・不正設定での起動を失敗させる。
- [ ] 既存のConsul登録、死活確認、認識WebSocketで代表音声の暫定字幕と確定文を利用できる。既存Kodamaと同じ短文・途中休止や訂正を含む音声の認識文、処理時間、CPU時間、ロード後・ピークRSSを比較し記録する。

## 設計判断

- 現行の [CPUサービス](../../../sincromisor-server/speech-recognizer-cpu/src/speech_recognizer_cpu/process.py) と [認識ワーカー](../../../sincromisor-server/speech-recognizer-cpu/src/speech_recognizer_cpu/worker.py) の共通処理を活用し、ネイティブ逐次復号部分を接続する。GPU版が現在参照しているKodamaの入口と依存はGPU移行まで利用できる形に保ち、辞書補正などの共通認識処理を複製しない。
- CPUサービスの `SINCRO_CPU_RECOGNIZER_MODEL_DIR` の既定を `/opt/sincromisor/models/tinyasr` に更新する。省CPUモードで `SINCRO_CPU_RECOGNIZER_THREADS=1`、`SINCRO_CPU_RECOGNIZER_BEAM_SIZE=1` を既定値とし、正の整数として検証する。CLI・設定クラス・Compose・設定例を同期する。GPU版は後続の移行までKodamaを参照するため、モデルディレクトリの既定が異なる移行期間を文書に明記する。
- `SpeechRecognizerCPU` のConsul登録名、既存待受・公開ポート、`/api/v1/SpeechRecognizerCPU/statuses`、`/api/v1/SpeechRecognizer/recognize`、MessagePack契約と認識器配置を維持する。

## 変更範囲

- [CPU認識パッケージ](../../../sincromisor-server/speech-recognizer-cpu/) のワーカー・起動・設定・対象テスト。
- [CPU版Dockerfile](../../../Docker/speech-recognizer-cpu/Dockerfile)、[CPU版Compose](../../../compose/speech-recognizer-cpu.yml)、設定例。
- CPU単独サービスに関する [SpeechRecognizer設計](../../../documents/design/backend/services/speech-recognizer.md)、[保存領域](../../../documents/design/infrastructure/storage.md)、該当する [Compose設計](../../../documents/design/infrastructure/compose.md)、パッケージREADMEと利用ガイド。

GPU版のCPU暫定認識への導入、残ったKodamaの実装・依存の撤去、CPUでシンクロモードを選べる配置の追加は対象外とする。

## 確認方法

- CPU認識の単体テストで差分・結合入力、確定、無音・空仮説、辞書補正、発話・接続の分離、実行中の取消回収後の閉鎖を確認する。共有認識パッケージと現行GPU版CPU暫定認識の対象テストも通す。
- CPU版イメージをビルドして起動し、コンテナ内から `curl -f http://127.0.0.1:8003/api/v1/SpeechRecognizerCPU/statuses` の成功と、既存認識WebSocketで代表音声を認識した結果を確認する。
- 代表音声によるKodamaとの資源比較を行う。環境依存の数値には固定の達成基準を設けず、2 vCPU・2 GBの実機全体の起動は別の検証とする。
- 変更対象のPython静的検査・テスト、Compose構成検査、Markdownとタスク管理の検査を行う。

次の着手先は [GPU版CPU暫定字幕の切り替えとKodama撤去](../task-270101231313-tinyasr-gpu-partial/task.md) とする。
