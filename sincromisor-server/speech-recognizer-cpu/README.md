# CPU音声認識

KodamaをCPUで実行し、既存の音声パイプラインへ暫定字幕と確定文を返す。実行時の外部APIは使わない。モデル・保存・通信契約は[SpeechRecognizer設計](../../documents/design/backend/services/speech-recognizer.md#cpu認識と共通処理)を参照する。

依存は `uv sync --locked --group speech-recognizer-cpu` で導入する。モデルは `python -m speech_recognizer_cpu.model_assets <資材ディレクトリ>` で固定版を準備し、`SINCRO_CPU_RECOGNIZER_MODEL_DIR` に指定する。起動は `python -m speech_recognizer_cpu.process`。Consul、公開側ホスト、保存先、辞書は `--help` と配布設定例で確認する。

`Docker/speech-recognizer-cpu/Dockerfile` はモデルをビルド時に取得・照合し、起動時はオフラインで使う。モデルの[公式説明](https://huggingface.co/ayousanz/kodama-ja-streaming-small/tree/71287e980fff51b1d185c9ab93d5597766aa4e05)、同梱の `assets/3rd_party/kodama/LICENSE` と `NOTICE` を参照する。

手動結合確認ではRTCモジュールから `go run ./internal/pipeline/client/testdata/probe_recognizer.go --address <host:port> --pcm <合成PCM> --session <試験ID>` を使う。標準出力には認識文を含むため、非公開検証原本へ保存する。
