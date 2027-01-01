# サーバーのログを探す

標準のCompose構成では、コンテナの標準出力・標準エラーをDockerの`fluentd`ログドライバー経由で各ホストのVectorへ集約し、VictoriaLogsで検索する（Vector自身は`local`ドライバーと`internal_logs`で収集する）。会話の不調を調べるには、[ログを検索する](../../documents/guides/logging-search.md) および [ログを使った障害切り分け](../../documents/guides/logging-troubleshooting.md) を参照する。

## 音声認識結果をファイルで確認する

音声認識サービスに `--voice-log-dir` を指定すると、そのディレクトリのセッション別フォルダーに、確定した認識結果のJSONと入力音声を保存する。音声はOpusに変換できればOpus、それ以外はWAVになる。固有名詞補正の記録については[音声認識サービスのREADME](../speech-recognizer-nemo/README.md#固有名詞補正の追跡記録)を参照する。
