# Pythonサービスの共通設定

各サービスが使う引数の読み取り、Consulへの登録・問い合わせ、運用ログの設定をまとめる。サービスに公開するクラスは[パッケージの入口](src/sincro_config/__init__.py)で確認できる。登録と解決の流れは[Consulの設計](../../documents/design/infrastructure/consul.md)、ログの項目は[ログ基盤の設計](../../documents/design/infrastructure/logging.md)を参照する。

## テスト

リポジトリのルートで[共通設定のテスト](tests/)を実行する。WebSocketの診断テストは4つのサービスの入口を読み込むため、各サービスの依存を含む `full` を指定する。

```sh
uv run --group dev --group full pytest sincromisor-server/sincro-config/tests
```
