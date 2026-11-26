# タスク実績集計のGit履歴走査を高速化し集計対象を整える

## 背景と目的

`scripts/tasks/metrics.mjs`（`npm run tasks:metrics`）には次の問題がある。

1. 全タスク（現在734件）に対して1件ずつ `execFileSync("git", ["log", "--format=%ct", "--", dir])` を直列起動するため、1回の実行に10秒以上を要する。
2. 引数なしの既定実行で734行すべてのテーブルを標準出力へ書き出すため、一覧性が低くエージェント実行時には出力切り詰めが発生する。
3. 旧 `documents/tasks` から一括移行された過去タスク群（`legacy_ids` を持つタスクや `attempts: 0` の移行タスク）が移行コミットと後続の一括メタデータ更新コミットの時刻差で集計されるため、全体の平均リードタイムが実態を表さない値になっている。

履歴走査を単一プロセス化し、出力と統計を実運用で判断に使える形へ改める。

## 完了条件

- [x] タスク数に比例した `git log` の個別起動を廃止し、`TASKS_ROOT` 配下を対象とした1回の `git log` ストリーム（または出力解析）から各タスクディレクトリの初回・最終コミット時刻とコミット数を集計する。
- [x] 全体サマリ出力では、進行中タスク（`open` / `blocked`）と直近完了タスク（既定件数を設け、`--all` 指定時のみ全件出力）を表示し、カテゴリ絞り込み（`--category=<category>`）にも対応する。`--json` の機械可読出力は後方互換または明示フラグで全件取得できる状態を保つ。
- [x] 平均リードタイム等の統計集計において、旧レイアウトからの移行タスクと現行運用で起票・完了したタスクを区別して表示する。
- [x] Git履歴出力のパース処理と統計分離ロジックに対する単体テストを `node:test` で追加する。
- [x] [タスク管理文書](../../README.md#スクリプト) の `tasks:metrics` の説明を更新する。

## 変更範囲

- 対象: `scripts/tasks/metrics.mjs`、`scripts/tasks/__tests__/`、`tasks/README.md`。
- 非対象: `.claude/metrics/agent-runs.jsonl` の収集フック仕様（`scripts/metrics/logAgentRun.mjs`）の変更。

## 実装方針

- `git log --format="COMMIT %ct" --name-only -- <TASKS_ROOT>` の出力を走査し、各コミット内で触られた `<TASKS_ROOT>/<category>/task-...` ディレクトリ単位でコミット回数・最小時刻・最大時刻を集計する（1コミット内で同一タスク配下の複数ファイルが変更された場合も1コミットとして数え、従来の `git log -- <dir>` と同じ意味を保つ）。

## 確認方法

- 追加した単体テストを `node --test` で実行する。
- リポジトリルートで `npm run tasks:metrics`、`npm run tasks:metrics -- --category=task-management`、`npm run tasks:metrics -- <任意の1タスクディレクトリ>` を実行し、出力を確認する。
- `npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check`、および変更ファイルの整形確認を実行する。

## 確認結果

- `scripts/tasks/__tests__/metrics.test.mjs` を追加し、`npm run tasks:test` で `git log` 一括出力パース、現行運用タスクと旧移行タスクの統計分離、CLI 引数解釈を確認した。
- `npm run tasks:metrics`、`npm run tasks:metrics -- --category=task-management`、`npm run tasks:metrics -- tasks/task-management/task-261126230718-unify-script-tests-node-runner` を実行し、約0.2秒で完了することと進行中＋直近完了サマリ・統計分離表示を確認した。
- 変更 Markdown の Prettier 整形・確認、`npm run tasks:index`、`npm run tasks:index:check`、`npm run tasks:check` がすべて通過した。
