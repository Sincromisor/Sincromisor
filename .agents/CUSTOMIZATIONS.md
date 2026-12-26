# run-task-agentsの独自変更

本書は、`/Users/aki/projects/run-task-agents` に対するSincromisor固有の差分を記録する。
作業手順キットを更新するときは、Codex用成果物の再生成前に各項目を確認する。生成手順と対応関係は [Codex CLI対応](../tasks/codex-cli.md) を参照する。

## タスクのメタデータ互換性

- 対象ファイル: `scripts/tasks/lib.mjs`、`scripts/tasks/setMeta.mjs`、`scripts/tasks/newTask.mjs`、`scripts/tasks/checkTasks.mjs`、`scripts/tasks/nextTasks.mjs`、既存の `tasks/**/meta.yaml`
- 上流との差分: 上流の `reviewed_sha` を追加しつつ、`legacy_ids` と `status=blocked` 時のみ出力する任意の `blocked_reason` を保持する。`legacy_ids` は上流と互換性のある独自の追加フィールドとして残し、新規タスクにも `legacy_ids: []` を設定して、直ちに `tasks:check` を通過できるようにする。`nextTasks.mjs` は `--category` による絞り込みと `blocked_reason` の表示に対応する。
- 理由: 移行済みの旧タスクIDと履歴参照を有効に保つため。
- 更新時の確認: `npm run tasks:check` を実行し、`legacy_ids` と `reviewed_sha` の両方が検証されることを確認する。

## 既存のタスク管理ツール

- 対象ファイル: `scripts/tasks/checkTasks.mjs`、`scripts/tasks/newTask.mjs`、`scripts/eval/setupWorktree.mjs`、`scripts/*/__tests__/*.test.mjs`、`package.json`
- 上流との差分: 上流にはSincromisorの `tasks:check` と `tasks:test` がないため、パッケージのスクリプトとして保持し、上流の `tasks:reindex` も公開する。役割を終えた旧移行スクリプト（`migrateLegacyTasks.mjs` / `migrateReviewedSha.mjs`）は廃止し、`newTask.mjs` の未登録カテゴリ保護（`--allow-new-category`）と `setupWorktree.mjs prune-branches` によるマージ済み `codex/*` ブランチ整理を備える。`scripts/*/__tests__/*.test.mjs` の単体テストは標準の Node.js テストランナー（`node:test`）へ統一する。
- 理由: 移行完了後の不要スクリプトを残さず、カテゴリ表記ゆれや残存ブランチの蓄積を防ぎながら、標準の Node.js 環境だけで検証できるようにするため。
- 更新時の確認: `npm run tasks:test`、`npm run tasks:check`、`npm run eval:worktree -- prune-branches` を実行する。

## 全体検査の構成

- 対象ファイル: `package.json`
- 上流との差分: `gateSteps` は `sincromisor-frontend` の `check`、`build`、`test` を実行する。Python全体の検査は、結果をキャッシュする既定の全体検査に含めない。
- 理由: 全体検査は高リスク変更や横断的な変更に向けたリポジトリ全体の健全性確認として位置付けるため。Markdown検査が無関係なファイルまで走査することから、通常の変更は対象を絞って確認し、サーバーコードを変更する場合はタスクごとにPythonの確認を選ぶ。
- 更新時の確認: サーバーのタスクが増えたら、対象を絞ったPythonの検査段階、またはサーバー専用の検査を検討する。

## ブランチの接頭辞

- 対象ファイル: `package.json`、`AGENTS.md`、`tasks/README.md`
- 上流との差分: `taskBranchPrefix` を `codex/` に設定する。実装ワークツリーは上流の `task/<task-id>` に代えて `codex/<task-id>` を使う。
- 理由: Codexのデスクトップ環境では、アシスタントが管理するブランチに `codex/` 接頭辞を使うため。
- 更新時の確認: 接頭辞をリポジトリおよびアプリ側のGit運用方針に合わせる。

## 完了処理コミットの雛形とコミットフック

- 対象ファイル: `package.json`、`scripts/tasks/lib.mjs`、`scripts/tasks/closeTask.mjs`、`scripts/tasks/reindex.mjs`、`scripts/git/checkCommitMessage.mjs`、`scripts/git/prepareCommitMessage.mjs`、`.githooks/commit-msg`、`.githooks/prepare-commit-msg`
- 上流との差分: Sincromisorはコミットメッセージを日本語の件名・本文（段落分け・箇条書き可）とトレーラーで構成し、定型確認コマンドや「残リスクなし」の反復記載を求めない。`taskClose.commitTemplate` には判定・試行回数と実在成果物参照（`{artifacts}` は `task.md` と、存在する場合のみの `eval.md` / `impl.md`）および `Refs:` フッターを定義し、`closeTask.mjs` はコミット前に `checkTasks.mjs` を実行する。`.githooks/prepare-commit-msg` はエージェント実行環境の環境変数から任意の `Agent:` トレーラー（ハーネス名・公開可能なバージョン）を自動補完し（手動環境では無変更）、`checkCommitMessage.mjs` は `Agent:` の任意指定と `--file` 実行時の `Refs:` 正規タスクID実在確認に対応する。
- 理由: 過去のモデル向け妥協であった一段落強制や定型句を廃止して履歴の可読性を高めつつ、他のエージェントや手動作業を妨げずに実行エージェントの版情報と実在する成果物・タスク参照を記録するため。
- 更新時の確認: `npm run tasks:close -- <task-dir> verdict=PASS attempts=1 --dry-run` と `npm run tasks:test` を実行し、生成・補完される本文が `tasks/README.md` と `tasks/commit-convention.md` の規約を満たすことを確認する。

## タスク雛形の構成

- 対象ファイル: `scripts/tasks/newTask.mjs`、`scripts/tasks/checkTasks.mjs`
- 上流との差分: 生成する必須ファイルは上流と同じ `task.md` と `meta.yaml` に揃える。Sincromisor固有の検査でも、レビュー記録や補助ディレクトリは任意とする。
- 理由: 記録が必要なときだけ成果物を作る運用に揃え、空ファイルの生成とコミット漏れを防ぐため。
- 更新時の確認: `node --test scripts/tasks/__tests__/optionalTaskArtifacts.test.mjs` で最小構成の生成・検査と必須ファイル欠落の検出を確認する。

## 原本文書へのリンク

- 対象ファイル: `.claude/agents/*.md`、`.claude/commands/*.md`、`tasks/AUTHORING-CHECKLIST.md`、`AGENTS.md`、`tasks/README.md`、`tasks/publication-boundary.md`、`tasks/commit-convention.md`、`tasks/workflow-reference.md`
- 上流との差分: 参照先を `AGENTS.md`、`README.md`、`documents/design/`、`documents/rules/`、`tasks/README.md`、および分割した `tasks/*.md` 参照文書とする。
- 理由: Sincromisorのプロジェクト説明、設計、コーディング規約の原本であるため。
- 更新時の確認: 生成済みスキルに、古い汎用文書のパスや複数のパッケージ管理ツールの例が残っていないか確認する。

## Codex用の生成成果物

- 対象ファイル: `.agents/skills/new-task/SKILL.md`、`.agents/skills/run-task/SKILL.md`、`.codex/agents/*.toml`、`.codex/hooks.json`
- 上流との差分: `.claude/` から生成する成果物をGit管理する。
- 理由: Codexのセッションで、別途生成を実行せずにローカルのスキルとエージェント定義を利用できるようにするため。
- 更新時の確認: `.claude/` の編集後に `npm run gen:codex` と `npm run gen:codex:check` を実行する。
- 実装時は `documents/rules/source-comments.md` と言語別の規約を直接適用する。タスクの受け入れ条件や `impl.md` / `eval.md` の監査台帳に複製しない。
- 独立レビュー・評価は、明示的な要求がある場合と高リスクな統合変更に限る。評価は実装ワークツリーを再利用する。`task-freshness-checker`、評価専用ワークツリー、レビュー・評価成果物の一律必須化は意図的に採用しない。

## 完了前の失敗調査

- 対象ファイル: `.claude/commands/run-task.md`、`.claude/agents/*.md`、`tasks/README.md`、`tasks/AUTHORING-CHECKLIST.md`
- 上流との差分: 受け入れ条件、セキュリティ、データ損失、公開契約、本番切替に直接関係し、今回の差分が原因である失敗だけを完了の停止条件にする。既存または対象外の失敗は、作業を止めずに報告する。失われやすい証拠の採取は、高リスクの実行時障害に限る。
- 理由: 趣味開発では、無関係な整形不備や変更前からの失敗で自律的な作業を止めないため。
- 更新時の確認: 必須確認が失敗した場合に、原因の特定と再実行の証拠がないままPASSを認めない指示が、生成済みエージェントに維持されていることを確認する。
- Biomeの助言的な警告は検査失敗と区別し、具体的な影響がなければコミットや成果物への定型的な記載を求めない。詳細は [タスク管理の警告方針](../tasks/README.md#biomeの警告の扱い) に従い、再生成時もこの区別を保持する。

## タスクの実装可能性と自律補完

- 対象ファイル: `.claude/commands/new-task.md`、`.claude/commands/run-task.md`、`.claude/agents/task-reviewer.md`、`.claude/agents/task-implementer.md`、`tasks/AUTHORING-CHECKLIST.md`、`tasks/README.md`、`scripts/tasks/newTask.mjs`
- 上流との差分: 起票時に必要な外部入力の供給元と消費先を追跡する。補完・縮小・判断待ちは [自律補完の基準](../tasks/AUTHORING-CHECKLIST.md#実行時の自律補完) に従い、明示的に要求された要件は削らない。また、[タスク分割の判断基準](../tasks/AUTHORING-CHECKLIST.md#タスク分割の判断基準) を `new-task` の既定動作へ組み込み、明示的な分割指示がない複合依頼でも `--depends` 付きで適切に分割しつつ、同一責務の実装・対象テスト・同期文書を細切れにしない歯止めを置く。
- 理由: 通常の実装確認で作業が止まることや、1依頼が巨大な単一タスクへ膨らむことを防ぎつつ、過剰分割や構成上の未決定事項での見落としも避けるため。
- 更新時の確認: `npm run gen:codex`、`npm run gen:codex:check`、`npm run tasks:check` を実行する。

## 趣味開発に合わせた作業手順

- 対象ファイル: `AGENTS.md`、`tasks/README.md`、`tasks/AUTHORING-CHECKLIST.md`、`documents/rules/source-comments.md`、`.claude/commands/*.md`、`.claude/agents/*.md`、`scripts/tasks/newTask.mjs`、`scripts/tasks/doneTask.mjs`
- 上流との差分: 通常の変更は現在のワークツリーで直接進め、対象を絞った確認と `npm run tasks:done -- <task-dir>` による一括完了準備を経て1コミットで完了する。専用ワークツリー、サブエージェント、独立評価、リポジトリ全体の検査は、分離が必要な統合作業または高リスク変更に限る。
- 理由: Sincromisorは個人の趣味開発であり、通常は変更を素早く届けることを優先するため。ただし、セキュリティ、データ損失防止、公開契約、明示的に要求された評価は必須条件のままとする。
- 本番コードの変更では、ソースコメントの確認を常に必須とする。変更した全シンボルと、変更の理解に直接必要な範囲を点検し、必須コメントの欠落や陳腐化があれば完了しない。省くのは監査台帳の作成であり、コメント点検の義務は維持する。
- 更新時の確認: 生成済みの指示が、通常の変更に専用ワークツリー、`npm run gate`、独立評価を要求しないことを確認する。

## 評価タスクの目的と完了判断

- 対象ファイル: `tasks/README.md`、`tasks/workflow-reference.md`、`tasks/AUTHORING-CHECKLIST.md`、`.claude/commands/new-task.md`、`.claude/commands/run-task.md`、`.claude/agents/*.md`
- 上流との差分: 調査・比較・評価では、[評価タスクの完了判断](../tasks/workflow-reference.md#調査比較評価タスクの完了判断) を起票・着手・完了に適用する。完了済みの関連判断も読み、候補・対照群・条件・結論とユーザーが判断したい問いを照合する。対象技術と前処理・配置コストの交絡防止、既存維持案の暗黙優遇禁止、実入力分布と標本の健全性（同一出力の盲検混入・特定1例パッチの禁止）、下流留保の否定根拠へのすり替え禁止、および入力依存実装での少数実入力スモークを明文化する。
- 理由: 作業量を抑える過程で評価目的が縮小され、手元の候補だけの試行や、交絡した比較・形式上の完了・留保のすり替えのまま採否が決まってしまうことを防ぐため。同時に、網羅試験や全通常変更への独立確認義務化は行わず、比較設計と採否の節目に絞ることで実装・評価コストとの釣り合いを保つため。
- 更新時の確認: 必要な測定を終えた否定的な結論と、資材不足などによる未測定・留保のすり替えを区別することを確認する。通常の局所変更の検査範囲は広げず、`npm run gen:codex` と `npm run gen:codex:check` で生成物を同期する。

## エージェントが読む範囲と判断の境界

- 対象ファイル: `AGENTS.md`、`.claude/commands/`、`.claude/agents/`、`.agents/skills/playwright-cli/SKILL.md`、`tasks/README.md`、`tasks/AUTHORING-CHECKLIST.md`、`documents/rules/coding-md.md`、設計索引と文書運用ガイド
- 方針: `AGENTS.md` には共通の制約と目的別の参照先を置き、スキルには適用場面と固有の手順を置く。起票と実行の依頼を区別し、通常の判断は担当者へ委ねる。詳細な規約や手順は入口へ複製せず、必要なときに参照先を読む。
- 採用範囲: [OpenAIの記事](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra)（2026-09-13参照）を参考に、参照範囲、スキル選択、確認・停止条件を整理した。特定モデルだけの手順にはせず、コメント品質・通信契約・公開成果物の制約を維持する。
- 生成対象: `new-task` / `run-task` とサブエージェントは原本から再生成する。`playwright-cli` は生成対象外であり、入口を直接編集する。既存の用途別参照資料は該当時だけ読む。
- 確認: 変更したMarkdownの整形、生成物同期、タスク整合性に加え、誤字修正・起票のみ・通常実装・高リスク変更・ブラウザー確認で必要な参照先と停止条件を辿る。性能改善や自律動作の効果は、文書検査だけでは断定しない。

## タスク成果物の公開範囲

- 対象ファイル: `AGENTS.md`、`tasks/README.md`、`tasks/publication-boundary.md`、`tasks/AUTHORING-CHECKLIST.md`、`.claude/commands/*.md`、`.claude/agents/*.md`、`scripts/tasks/lib.mjs`、`scripts/tasks/newTask.mjs`、`scripts/tasks/checkTasks.mjs`、`scripts/tasks/closeTask.mjs`、`documents/rules/coding-md.md`
- 上流との差分: タスク名、メタデータ、タスク本文、独立確認の記録、添付資料、索引、コミットの件名・本文に同じ公開範囲を適用する。閲覧制限のある調査記録は元のサービスまたは既存のGit管理外領域で扱い、残リスクの記録義務を公開の許可とは解釈しない。`tasks:check` と `tasks:close` の双方で `findPrivateArtifacts` を共有し、動画・画像・未加工再生記録・`artifacts/private/`・5 MiB超の成果物を拒否する。
- 理由: 公開リポジトリの作業記録が、取得元のアクセス制限を超える情報共有にならないようにするため。
- 開発用デプロイ環境の記録は、伏字化、役割名への置換、集計を行っても公開しない。ルートREADMEは利用検討者向けとし、文書整理の依頼を公開の許可とは解釈しない。起票前とステージ後に本文・参照先・メタデータ・コミット文面を点検する。
- 更新時の確認: 起票・実装・独立確認・完了処理の各手順が `tasks/publication-boundary.md`（およびアンカー互換の `tasks/README.md#公開成果物と非公開検証原本`）を参照し、通常の直接コミット（`npm run tasks:check`）と専用ワークツリー経路（`npm run tasks:close`）の双方に同じ基準が適用されることを確認する。生成後は `npm run gen:codex:check` で同期を検証する。

## Markdown検査と新規起票カテゴリ

- 対象ファイル: `package.json`、`scripts/tasks/checkMarkdown.mjs`、`scripts/tasks/markdownFiles.mjs`、`scripts/tasks/newTask.mjs`
- 上流との差分: 通常のMarkdown検査・整形は進行中タスク、変更されたタスク文書、索引とタスク外の従来対象に絞り、全量モードを別途提供する。旧17カテゴリへの新規起票を拒否し、標準カテゴリを案内する。
- 理由: 完了済みタスクの参照を維持しながらMarkdown検査の所要時間と分類の重複を減らす。
- 更新時の確認: `npm run tasks:test` と `npm run check:md` を実行し、対象選定と凍結カテゴリの拒否を確認する。
