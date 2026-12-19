# 音声翻訳サービス

リアルタイム音声翻訳を提供するPythonサービス。起動設定とエンジンの仕様は[音声翻訳サービスの設計](../../documents/design/backend/services/speech-translator.md)、モデルの準備とコンテナ起動は[Compose設計](../../documents/design/infrastructure/compose.md#任意の音声翻訳)を参照する。

## テスト

リポジトリのルートで疑似エンジンを含むモデル不要のテストを実行する。

```sh
uv run --group dev --group speech-translator pytest sincromisor-server/speech-translator/tests -m "not model"
```
