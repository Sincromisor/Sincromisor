# 日本語解析サービス

入力テキストと話者指定を受け取り、VOICEVOXでそのまま合成できる `VoiceVoxQuery` JSONを返すHTTPサービス。[起動入口](JapaneseAnalyzerProcess.py)で待受先とVOICEVOX接続先を受け取り、共通JSONLログ設定で起動する。契約と運用手順は[日本語解析サービスの設計](../../documents/design/backend/services/japanese-analyzer.md)を参照する。

## テスト

リポジトリのルートで[日本語解析サービスのテスト](tests/)を実行する。

```sh
uv run --group dev --group japanese-analyzer pytest sincromisor-server/japanese-analyzer/tests
```
