# Codex CLI対応

## 目的

run-task-agentsのClaude Code用定義からCodex CLI用のスキル・サブエージェント・フックを生成する手順と、両環境の対応関係をまとめる。

作業手順と確認方法は [タスク管理](README.md)、上流キットとの差分は [独自変更](../.agents/CUSTOMIZATIONS.md) を参照する。

## 前提

- Codex CLIでスキル、サブエージェント、プロジェクトのフックを利用できる環境を用意する。従来の動作確認は0.137以降を前提としていた。
- GitとリポジトリのNode.js実行環境を用意する。

## 生成手順

リポジトリルートで次を実行する。

```sh
npm run gen:codex
npm run gen:codex:check
```

生成元は `.claude/` にある。生成対象の変更は生成元を編集してから再生成する。`gen:codex:check` は生成元との差分や生成元を失ったファイルが残っている場合に終了コード1を返す。

生成元を改名・削除した際、生成印を持つ不要なファイルと空になったスキルディレクトリは `gen:codex` が削除する。手書きのファイルは対象外であり、`.agents/skills/playwright-cli/` は直接編集する。

生成処理の詳細は [genCodex.mjs](../scripts/gen/genCodex.mjs) を参照する。

## Claude CodeとCodexの対応関係

| Claude Code                         | Codex                            | 変換内容                                                                                |
| ----------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------- |
| `.claude/commands/*.md`             | `.agents/skills/<name>/SKILL.md` | メタデータから `name` / `description` を生成し、本文の相対リンクを補正する              |
| `.claude/agents/*.md`               | `.codex/agents/*.toml`           | 本文を `developer_instructions` に変換し、ツールとモデルの設定を変換する                |
| `.claude/settings.json` のフック    | `.codex/hooks.json` のフック     | Claude Codeの `Task` / `Agent` とCodexの `close_agent` の完了を同じ計測スクリプトで扱う |
| `AGENTS.md`                         | `AGENTS.md`                      | 共通の指示を参照する                                                                    |
| `scripts/` のタスク管理・検査・評価 | 同じスクリプト                   | 変換不要                                                                                |

## モデルの対応づけ

[package.json](../package.json) の `codexGen.modelMap` でClaude Codeのモデル名とCodexのモデル名を対応づける。対応が未定義の場合は生成されたエージェント定義から `model` を省略し、親セッションのモデルを継承する。

## 実行環境による差分

- ツール制限は `sandbox_mode`（`read-only` / `workspace-write`）とエージェント本文の指示で表現する。生成時にはClaude Codeの `tools:` に `Write` または `Edit` が含まれる場合に `workspace-write` を設定する。
- Codexでは必要に応じて親エージェントがサブエージェントを明示的に起動する。起動条件は [作業経路とブランチ](README.md#作業経路とブランチ) に従う。スキルは説明文から暗黙的に選択される場合もある。
- 計測フックは対話セッションでの利用を前提とする。Codex CLI 0.139.0では、非対話の `codex exec` でプロジェクトのフックが発火しないことを確認している。生成されたフックは `close_agent` の `PostToolUse` から [logAgentRun.mjs](../scripts/metrics/logAgentRun.mjs) を呼び出す。計測データを取得できない場合も通常のタスク実装は継続する。
