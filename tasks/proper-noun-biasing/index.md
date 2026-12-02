# Proper Noun Biasing Tasks

固有名詞補強設計と辞書仕様を、実装可能な単位へ分解したタスク一覧。

以下の Open / Done は移行元 README の履歴メモです。現在の状態は、このページ下部の AUTOGEN index と各タスクの `meta.yaml` を正本にします。

## Open

- なし

## Done

- `TASK-1000`: NeMo biasing / N-best 実現性スパイク
- `TASK-1001`: 辞書ロード基盤と設定追加
- `TASK-1002`: confirmed 時の一意読み辞書補正
- `TASK-1003`: 曖昧語保留と文脈解決の土台
- `TASK-1004`: context biasing の導入
- `TASK-1005`: N-best 再ランキングの導入
- `TASK-1006`: テスト・評価用データ整備

## Evaluation Assets

- `TASK-1006-evaluation-dataset.csv`
- `TASK-1006-manual-verification.md`

## Related Design

- `documents/design/backend_speech_recognizer_proper_noun_biasing.md`
- `documents/design/backend_speech_recognizer_proper_noun_dictionary.md`

> Migrated from `documents/tasks/proper_noun_biasing/README.md`.
> Legacy task count in this category: 7.

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## タスク一覧（自動生成 / 全 10 件）

### done（完了） — 10 件

| タスク                                                                                                                 | タイトル                                                     | 判定    | 依存 |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------- | ---- |
| [task-1000-nemo-biasing-and-nbest-feasibility-spike](./task-1000-nemo-biasing-and-nbest-feasibility-spike/task.md)     | nemo biasing and nbest feasibility spike                     | ✅ PASS | —    |
| [task-1001-proper-noun-dictionary-loader-and-config](./task-1001-proper-noun-dictionary-loader-and-config/task.md)     | proper noun dictionary loader and config                     | ✅ PASS | —    |
| [task-1002-confirmed-unique-yomi-postprocess](./task-1002-confirmed-unique-yomi-postprocess/task.md)                   | confirmed unique yomi postprocess                            | ✅ PASS | —    |
| [task-1003-ambiguity-hold-and-context-rule-foundation](./task-1003-ambiguity-hold-and-context-rule-foundation/task.md) | ambiguity hold and context rule foundation                   | ✅ PASS | —    |
| [task-1004-context-biasing-for-confirmed](./task-1004-context-biasing-for-confirmed/task.md)                           | context biasing for confirmed                                | ✅ PASS | —    |
| [task-1005-nbest-reranking-for-ambiguous-terms](./task-1005-nbest-reranking-for-ambiguous-terms/task.md)               | nbest reranking for ambiguous terms                          | ✅ PASS | —    |
| [task-1006-tests-and-evaluation-dataset](./task-1006-tests-and-evaluation-dataset/task.md)                             | tests and evaluation dataset                                 | ✅ PASS | —    |
| [task-261122001914-dictionary-permissions](./task-261122001914-dictionary-permissions/task.md)                         | 辞書の権限調整で内容が変わる問題を修正する                   | ✅ PASS | —    |
| [task-261122183844-ignore-local-dictionaries](./task-261122183844-ignore-local-dictionaries/task.md)                   | 管理者が配置する固有名詞辞書をGitから除外する                | ✅ PASS | —    |
| [task-261202225413-parakeet-context-biasing-nbest](./task-261202225413-parakeet-context-biasing-nbest/task.md)         | Parakeetで固有名詞の文脈補強と上位候補の再順位付けを実装する | ✅ PASS | —    |

<!-- AUTOGEN:tasks END -->
