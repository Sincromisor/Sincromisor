# GPU音声認識のCPU暫定字幕をTinyASRへ移行しKodamaを撤去する

## 背景・目的

[CPU認識サービスの切り替え](../task-270101231310-tinyasr-cpu-service/task.md) に続き、GPU版の `SINCRO_RECOGNIZER_PARTIAL_MODE=cpu` も同じTinyASRの実装へ移行し、Kodamaへの依存を解消する。

## 完了条件

- [x] GPU認識器は `partial_mode=cpu` を選んだときだけTinyASRの共有モデルを読み込み、未確定要求をCPU暫定専用の実行器で処理する。CPU暫定・GPU確定の独立実行、GPUの先読み復帰と退避、GPU確定時の辞書補正・保存、スコア欠測の既存契約を維持する。
- [x] CPU暫定セッションを確定GPU認識の前または切断・失敗時に解放し、サービス終了時には受付済みCPU暫定処理の回収後にTinyASRの共有モデルを解放する。接続・発話間で状態を混ぜない。
- [x] GPU版イメージのビルド時に先行タスクと同じTinyASR資材・ライブラリを組み込み、CPU版と同じモデルディレクトリ、スレッド数、探索幅、既定値を利用できる。起動時に取得を必要とせず、`cpu` 選択時の資材不備・不正設定を検出する。
- [x] CPU認識の2経路がTinyASRを使う状態で、Kodama専用の実装、依存宣言、モデル取得手順、イメージ資材とライセンス資料を撤去する。他サービスが利用する依存は維持し、ロックファイルを同期する。現行設計・設定例・ログのモデル識別子を最終構成へ更新する。

## 実装方針・変更範囲

- [NeMo版の起動処理](../../../sincromisor-server/speech-recognizer-nemo/SpeechRecognizerNemoProcess.py) にある `create_cpu_session` の生成元を、CPU単独サービスで採用した共有CPU認識器へ切り替える。GPU確定用のParakeet・`throttled` / `gpu` 暫定処理は既存契約に従う。
- [NeMo版の暫定処理と設定](../../../sincromisor-server/speech-recognizer-nemo/)、[共通認識実行器](../../../sincromisor-server/sincro-recognizer/)、[CPU認識パッケージ](../../../sincromisor-server/speech-recognizer-cpu/) の該当実装・テスト。共有CPU実装の一時的なKodama用入口を撤去する。
- [GPU版Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile)、[GPU版Compose](../../../compose/speech-recognizer.yml)、CPU版の不要依存・資材、設定例、共有ロックファイル。
- `SINCRO_CPU_RECOGNIZER_MODEL_DIR=/opt/sincromisor/models/tinyasr`、`SINCRO_CPU_RECOGNIZER_THREADS=1`、`SINCRO_CPU_RECOGNIZER_BEAM_SIZE=1` の供給元を、CPU版とNeMo版のCLI・設定クラス・Compose・設定例で一致させる。ライセンスと資材準備手順を両イメージで共通化する。
- 現行の [SpeechRecognizer設計](../../../documents/design/backend/services/speech-recognizer.md)、[Compose設計](../../../documents/design/infrastructure/compose.md)、[保存領域](../../../documents/design/infrastructure/storage.md)、関連パッケージREADMEや利用ガイドを同期する。完了済みの比較・作業記録は保持する。

シンクロモードのCPU認識配置追加、SpeechExtractorの置き換え、GPU確定認識のモデル変更、小規模VPS向けのサービス構成変更は別の作業範囲とする。

## 確認方法

- GPU版のモデル選択・CPU暫定認識・実行器分離・先読み退避関連テストと、CPU単独サービスの回帰テストを実行する。`throttled` / `gpu` 選択時のTinyASR非ロード、資材欠落・不正設定、発話確定・切断での状態回収を確認する。
- GPU版イメージをビルドして資材とライブラリの組み込みを確認し、CPU暫定字幕からGPU確定に進む代表音声で既存認識経路を確認する。GPU版の既存 `/api/v1/SpeechRecognizer/statuses` による死活確認を維持する。
- Kodamaの未使用実装・依存の撤去後にCPU版とGPU版の対象検査、変更範囲のPython静的検査・テスト、Compose構成検査、Markdownとタスク管理の検査を行う。特定のVPS性能や複数実機の確認は完了条件にしない。

## 確認結果

- CPU暫定の生成元をCPU単独認識と同じTinyASRワーカーに変更した。共有モデルの明示解放は両実行器の回収後に行い、GPU初期化失敗時にもCPUモデルを解放する。
- GPU版の設定、モデル選択、CPU暫定、実行器分離、退避・復帰、終了時解放の対象テスト71件に成功した。実TinyASRモデルとGPU代替ワーカーを既存実行器で接続し、日本語の暫定字幕・GPU確定への引継ぎ・先読み通知・次発話の状態初期化・終了後のCPU資源解放を確認した。
- [先行タスク](../task-270101231310-tinyasr-cpu-service/task.md) で変更前の実行器でも再現した、StarletteテストクライアントのWebSocket閉鎖時のキャンセル例外が発生する退避HTTPテスト1件は既存不整合として区別した。
- ロック済みの新規CPU専用環境にONNX Runtime・tokenizers・Torchが導入されないことを確認した。CPU認識と共通認識の81テスト、実TinyASR・Consulによる死活確認・WebSocket認識・全PCM保存および終了確認を再度通した。
- 両Dockerfileの資材準備手順とComposeの既定・上書き設定を公式Compose CLIおよびインフラテスト14件で確認した。Ruff、ty、構造検査、コメント点検、ロックファイル、Markdown、タスク管理の検査を通過した。Kodama専用の実装、モデル準備、依存宣言、ライセンス資材を撤去し、過去の比較記録は保持した。
- DockerデーモンとCUDAの実行環境が利用できないため、Linux配布イメージの実ビルド・GPUでの実モデル確定認識は未実行。共通ネイティブビルドの実動作、固定資材の照合、構成検査と実CPU・GPU代替経路の結合確認を根拠として移行を完了した。実機での配布イメージとCUDA推論の確認、2 vCPU・2 GB環境でのサービス全体の計測は残る。
