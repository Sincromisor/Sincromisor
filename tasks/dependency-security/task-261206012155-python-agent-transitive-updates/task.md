# Pythonのファイルロック依存を更新する

## 目的と変更内容

Hugging Face HubやPyTorchが使うfilelockを4.2.10から4.3.2に更新した。Pythonワークスペースの依存制約の下限を4.3.0に上げ、ロックファイルを同期した。

## 確認結果

- Python 3.14で開発用と全サービス用の依存をロックから導入し、`uv lock --no-config --check --offline` で整合性を確認した。
- Hugging Face Hubの `WeakFileLock` で、一時ファイルのロック取得、競合時のタイムアウト、解放後の再取得を確認した。
- Pythonサーバーの既存テストは447件成功、4件スキップで、サブテストも7件成功した。
