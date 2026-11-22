# 文章処理サービス

認識済みの発話を受け取り、読み上げる文章とチャット・テロップ用の情報を生成する。[WebSocketの入口](TextProcessorProcess.py)では、会話モードに応じて処理を振り分ける。各モードの責務と応答の完了条件は[文章処理の設計](../../documents/design/backend/services/text-processor.md)を参照する。

## テスト

リポジトリのルートで[文章処理のテスト](tests/)を実行する。

```sh
uv run --group dev --group text-processor pytest sincromisor-server/text-processor/tests
```
