# AgentServerのHTTPとファイル検索の依存を更新する

## 変更内容

- AgentServerのMCP接続とWebSocketアダプターが共有する `@hono/node-server` を1.19.19から2.1.11へ更新した。2系に対応する `@hono/node-ws` 1.3.2をロックした。
- Mastra CLIの `archiver` 8.0.0配下に限り、`readdir-glob` を4.0.0に指定した。これによりファイル検索に使う `minimatch` が10.2.6から11.0.9へ更新された。

## 確認結果

- AgentServerで `npm ci` と `npm run check` が成功し、`npm test` は13件すべて成功した。
- `archiver` の `ZipArchive.glob` でJSONファイルを選択し、除外指定したロックファイルがアーカイブに含まれないことを確認した。
- `npm run build` が成功した。配布物のロックファイルとインストール済み依存の両方で、MCPが `@hono/node-server` 2.1.11を使用することを `npm ls` で確認した。
