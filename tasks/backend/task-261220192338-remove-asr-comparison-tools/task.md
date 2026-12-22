# 音声認識の比較検証ツールutils/asr-comparisonと関連プローブを撤去する

## 背景 / 目的

2026年11月の音声認識三系統比較（NeMo / Kodama / Gemma 4）のために作成した比較スクリプト群（`utils/asr-comparison/`、約 40 ファイル）と、同ツールから呼び出される比較専用プローブ群（`sincromisor-server/agent-server/probes/`）がリポジトリに残っている。三系統比較は完了しており、対象の `gemma-chat` や ReazonSpeech 選択も撤去するため、これらの検証ツールを保守し続ける必要がない。

本タスクでは `utils/asr-comparison/` と `sincromisor-server/agent-server/probes/` を撤去し、関連する設定・ドキュメントの参照を整理する。

## 完了条件（受け入れ条件）

- [x] **比較ツール・プローブの削除**:
    - `utils/asr-comparison/` ディレクトリ一式を削除する。
    - `sincromisor-server/agent-server/probes/` ディレクトリ一式を削除する（本番 `agent-server` のビルド・実行・通常テストから参照されていないことを確認したうえで削除する）。
- [x] **周辺設定・文書リンクの整理**:
    - [package.json](../../../package.json)（`check:md` / `format:md` の `"utils/**/*.md"` 等）や [pyproject.toml](../../../pyproject.toml)（`[tool.ty.src]` 等）で削除後にエラーや空グロブ失敗が起きないことを確認・必要なら調整する。
    - 現在文書（[documents/migration/multimodal-asr/README.md](../../../documents/migration/multimodal-asr/README.md)、`validation.md` 等）から `utils/asr-comparison/` または `agent-server/probes/` へのリンク切れを解消し、比較ツールは撤去済みである旨へ整理する。
- [x] **対象検査の通過**:
    - `npm run check:md`（または変更対象 Prettier 検査）、`npm run tasks:fixlinks -- --check`（削除した検証ツールへのリンク切れが現在文書に残っていないこと）、`agent-server` ビルド/テスト確認、`uv run --offline --locked --group dev ty check` が通過する。

## 設計判断

- **過去完了タスクの履歴扱い**: `tasks/multimodal-asr/` 以下の完了済みタスク文書には当時の検証記録として `utils/asr-comparison/` への参照が含まれる。`npm run tasks:fixlinks -- --check` が完了済みタスクの相対リンク切れをエラーとする場合は、履歴文書の意味を変えない範囲でファイルパス表記（コードスパン）へ切り替えるなど、リンク検査が通る形に整える。

## スコープ境界

- 対象
    - `utils/asr-comparison/` の削除
    - `sincromisor-server/agent-server/probes/` の削除
    - 現在文書および設定ファイルからの参照整理
- 今回行わないこと
    - `utils/` 配下の他のツール（`utils/setup-devenv/` 等）の変更
    - 本番の認識器・Compose・Go 実装の撤去（別タスクで実施）

## 実装方針

- 削除前に `rg -l "asr-comparison|agent-server/probes"` で全参照元を確認し、本番コードやテストスクリプトからの参照が残っていないことを確かめる。
- `utils/` 配下に他の `.md` ファイル（例: `utils/setup-devenv/README.md`）が残るため、`package.json` の `"utils/**/*.md"` は引き続き機能することを確認する。

## テスト

- リンク・Markdown 検査:
    - `npm run tasks:fixlinks -- --check`
    - `npm run check:md`
- 型検査・AgentServer 確認:
    - `uv run --offline --locked --group dev ty check`
    - `sincromisor-server/agent-server/` の既存ビルドまたはチェックコマンドに支障がないことの確認

## ドキュメント同期の要否

要。`documents/migration/multimodal-asr/` 等の削除対象への参照リンクを同期する。

## 実施・確認結果

- `utils/asr-comparison/` 一式と `sincromisor-server/agent-server/probes/` 一式を削除した。
- `documents/migration/multimodal-asr/validation.md` および `tasks/multimodal-asr/` 配下 16 ファイルの旧比較ツール相対リンクをコードスパン表記へ整理した。
- 確認結果:
    - `npm run tasks:fixlinks -- --check`: PASS（壊れリンク 0 件）
    - `npm run check:md`: PASS
    - `uv run --offline --locked --group dev --group voice-synthesizer ty check utils`: PASS
    - `sincromisor-server/agent-server`: `npm run check` / `npm run test`（13 件）PASS
