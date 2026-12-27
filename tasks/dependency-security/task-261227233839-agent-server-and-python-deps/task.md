# AgentServerとPythonの依存パッケージを更新する

## 変更内容

- AgentServer（`sincromisor-server/agent-server/package-lock.json`）で以下の推移依存を更新した。
    - `cross-spawn`: `7.0.6` -> `7.1.2`
    - `minimatch`: `11.0.9` -> `11.0.13`
    - `tar`: `7.5.24` -> `8.1.10`（あわせて `e2b` を `2.67.1` -> `2.68.0`、`@e2b/dockerfile-utils` を `0.1.2` -> `0.1.3` へ更新し、不要になった推移依存を除去）
    - `hono`: `4.13.18` -> `4.13.28`
- Pythonワークスペース（`pyproject.toml`・`uv.lock`）で以下の推移依存を更新し、`pyproject.toml` の `[tool.uv] constraint-dependencies` に下限制約（`fsspec>=2026.6.0`、`hydra-core>=1.3.8`、`lightning>=2.6.6`）を追加してロックファイルを同期した。
    - `fsspec`: `2025.12.0` -> `2026.6.0`
    - `hydra-core`: `1.3.2` -> `1.3.8`
    - `lightning`: `2.4.0` -> `2.6.6`
    - `nemo-toolkit`: `3.0.0` -> `3.1.0`（これに伴い `nemo-toolkit[asr]` が固定要求する `lhotse` が `2.0.1` -> `2.0.0a6` へ切り替わった）

## 確認結果

- AgentServerで `npm ci` と `npm test`（14件すべて成功）を確認した。`npm ls` で更新後の各バージョンが解決されることを確認した。
- AgentServerで `npm run build` が成功し、配布物ディレクトリ（`.mastra/output`）の `npm ls` で `cross-spawn@7.1.2` と `hono@4.13.28` が導入されることを確認した。
- AgentServerの `npm run check` は、変更前から存在する2件の型エラー（`src/mastra/streamMemory.ts:209`・`src/mastra/__tests__/speculativeMemory.test.ts:217`）で失敗した。今回の依存更新に起因する新規エラーはなかった。
- Pythonワークスペースで `uv lock --no-config --check --offline` と `uv sync --no-config --frozen --group dev --group full` が成功した。
- `.venv/bin/python` で `fsspec`・`hydra-core`・`lightning`・`lhotse`・`nemo.collections.asr` のインポートと基本動作を確認した。
- `.venv/bin/pytest sincromisor-server/speech-recognizer-nemo/tests sincromisor-server/sincro-recognizer/tests sincromisor-server/speech-recognizer-cpu/tests` は178件すべて成功し、`.venv/bin/ty check sincromisor-server/speech-recognizer-nemo` も通過した。
- Pythonサーバー全体（`.venv/bin/pytest sincromisor-server`）は750件成功・8件スキップ・7件失敗となった。失敗7件はいずれも変更前から存在する `sincro-config` のWebSocketテスト（`test_websocket_first_failure.py` の `TextProcessorWorker` 相対インポート、および `test_websocket_lifecycle.py` の `VoiceSynthesizer` 初期化 `AttributeError`）であり、今回の依存更新による悪化はない。
