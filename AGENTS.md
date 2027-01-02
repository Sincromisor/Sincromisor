# AGENTS.md

Sincromisor を変更するエージェントの入口。ここには共通の制約を置く。設計・規約・手順は、作業に関係する文書を読む。

## プロジェクト

ブラウザー上で好きなキャラクターと会話し、そのキャラクターになれるサービス基盤。ローカルまたはオンプレミスでの提供を基本とし、外部サービスのAPIの利用を前提にしない。AgentServerと接続先LLMも管理下の環境へ配置する。

- `sincromisor-server/`: Go/PionがWebRTCと音声パイプラインを調停し、Pythonの音声区間抽出・音声認識・応答生成・音声合成の各サービスへ接続する。サービス発見にはConsulを使う。
- `sincromisor-frontend/src/`: TypeScript、Vite MPA、Reactの共通枠組み、Three.js / VRM 1.0。`app/` はアプリ制御、`features/` は機能、`character/` は描画・動作、`pages/` はページ。
- `sincromisor-config/`: Go 製の配備設定・診断 CLI。`sincromisor.yaml` から `.env` / `env/*.env` を生成し、静的検証・分散参加・稼働診断を担う。
- `documents/design/`: 現在有効な設計と契約。作業記録は `tasks/` に置く。

## 作業の進め方

- 通常の実装判断、ローカルでの編集、対象確認、今回の変更による失敗の修正は、その都度承認を求めずに行う。未決定事項が要求結果や安全性を左右する場合だけ確認し、回答に依存しない作業は継続する。
- 文書やスキルの指示を理由に確認や停止を行う場合は、読んだファイルへのリンク、該当箇所の引用、今回への適用理由を示す。明文の要求と自分の解釈を区別する。
- 本プロジェクトは開発者1名の趣味開発である。後方互換性より負債を残さないことを優先し（既存契約の変更時は影響を明示する）、評価や検証は自動確認と代表的な実入力で判断できる軽量な設計とする。配備ハードウェアや音響環境で結果が大きく変わる項目は、設定で調整できる形にして実利用の中で改善する。
- 通常の変更は現在のワークツリーで直接進め、対象確認のうえ1コミットで完了する。専用ワークツリーや独立レビュー・評価は、明示的な要求がある場合、分離が必要な統合変更、または失敗コストが高い変更に限定する。
- 必須要件の根拠は、ユーザー要求、既存契約、再現済み不具合、セキュリティやデータ損失の防止、実行上の制約のいずれかとする。根拠のない性能値・網羅試験・複数環境対応は追加しない。明示的に要求された要件を簡略化のために削らない。
- 対象確認が通れば完了処理へ進む。検査の拡大や再実行は、追加変更・失敗・未解決の懸念がある場合に行う。変更前からある対象外の不整合は、今回の変更で悪化させない限り停止理由にしない。詳細は [確認コマンド](tasks/README.md#確認コマンド) と [警告方針](tasks/README.md#biomeの警告の扱い) を参照する。
- ルートの `README.md` は利用を検討する人の入口とし、製品概要・必要環境・導入・使い方を案内する。ソース変更の手順は開発者向け文書に置く。
- 開発用デプロイ環境の構成、接続経路、更新・復旧手順、稼働状態、運用履歴は、公開リポジトリに記録しない。実値の伏字化や役割名への置換だけでは公開可能と判断しない。[成果物の公開範囲](tasks/publication-boundary.md) に従う。
- ユーザーの未コミット変更を上書きしない。
- Dependabotなど閲覧制限のある調査結果、秘密情報、実写素材を扱う場合は、起票・記録前に [成果物の公開範囲](tasks/publication-boundary.md) を確認する。公開タスク、索引、コミットの件名・本文に非公開情報を転記しない。
- `work` ディレクトリは開発者用の一時作業ディレクトリである。エージェントが一時的な作業先として使う場合は `work.agents` を用いる。いずれも削除される前提で利用する。

## 対象に応じて読む

対象ファイルや問題が分かっていれば、関連コードと必要な規約・契約の確認から着手する。以下の一覧を一括で読む必要はない。全体像が必要な場合は [README.md](README.md) と [構成概要](documents/design/architecture/overview.md) を、参照先が不明な場合は [設計索引](documents/design/index.md) を参照する。

| 作業                     | 参照先と確認する内容                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebRTC・通信契約         | [フロントとのRTC契約](documents/design/contracts/frontend-rtc.md)、[音声パイプライン契約](documents/design/contracts/audio-pipeline-websocket.md)。`sincro-rtc/internal/signaling/`・`internal/rtc/` とフロントエンドの `features/rtc/rtcTalkClient.ts` など、提供側と利用側を確認する                                                                                                                         |
| UI・ページ・3D           | [Web UI・UX設計原則](documents/rules/web-ui-ux.md) を設計判断に適用し、[共通枠組み](documents/design/frontend/app-shell.md)、[ページ構成](documents/design/frontend/pages.md)、[キャラクター概要](documents/design/frontend/character/overview.md) から変更対象を選ぶ                                                                                                                                          |
| 下流サービス             | [バックエンドサービス](documents/design/index.md#バックエンドサービス) から対象サービスの責務と接続方法を確認する                                                                                                                                                                                                                                                                                              |
| Docker Compose管理       | 構成変更、起動停止、障害調査、保存領域の整理、開発用イメージのビルドを行う前に [Docker Compose管理ルール](documents/rules/docker-compose.md) を読む。公式スキルの選択や、容量確認・作成物の追跡・後片付けも同ルールに従う                                                                                                                                                                                      |
| 設定・起動・保存領域     | [Compose](documents/design/infrastructure/compose.md)、[配備設定ツール](documents/design/infrastructure/config-tool.md)、[Consul](documents/design/infrastructure/consul.md)、[保存領域](documents/design/infrastructure/storage.md)。設定追加時は `examples/compose.env` / `examples/env/*.env`、`compose.yml` / `compose/`、`sincromisor-config/internal/schema/fields.go`、設定クラス、実装、設計を同期する |
| コード                   | [構造規則](documents/rules/code-structure.md) と対象言語の規約（[Python](documents/rules/coding-py.md) / [TypeScript](documents/rules/coding-ts.md) / [Go](documents/rules/coding-go.md) / [C++](documents/rules/coding-cpp.md)）を確認する                                                                                                                                                                    |
| 本番コードのコメント     | [コメント品質](documents/rules/source-comments.md) を確認する。安全な変更と調査時間の短縮を両立するため、変更したシンボル・処理群・判断と、変更の理解に直接必要な範囲をすべて点検する。既存コードに由来する問題であっても、必須コメントの欠落・説明不足・陳腐化は解消してから完了する                                                                                                                          |
| Markdown                 | [Markdown規約](documents/rules/coding-md.md) を確認する。設計文書の作成・分割・廃止では [文書運用ガイド](documents/design/documentation-guide.md) も確認する                                                                                                                                                                                                                                                   |
| タスク・コミット         | [タスク管理](tasks/README.md) を確認する。起票時の追加観点は [起票チェックリスト](tasks/AUTHORING-CHECKLIST.md) の該当節を参照する                                                                                                                                                                                                                                                                             |
| エージェント文書・スキル | 下記の編集元と [独自変更](.agents/CUSTOMIZATIONS.md) を確認する                                                                                                                                                                                                                                                                                                                                                |

説明文、見出し、表の列名、コードコメントは一般的な日本語で書く。識別子、設定キー、原文引用、公式の固有名詞など正確な原表記が必要な箇所だけ英語を使う。

通信契約（エンドポイント / JSON / DataChannel / msgpack）を変更する場合は破壊的変更として明示し、フロントエンドとサーバーの双方を確認する。設計を変更した場合は該当文書を同期し、設計索引から辿れることを確認する。

## スキルの選択と編集元

- タスクの起票を依頼された場合は `new-task`、既存タスクの実行を依頼された場合は `run-task` を使う。起票だけの依頼を実装へ広げない。次タスクの抽出には `npm run tasks:next` を使う。
- ブラウザーの操作・画面確認・Playwrightテストを扱う場合は [Playwright CLI利用ルール](documents/rules/playwright-cli.md) に従い、`playwright-cli` スキルを使う。UIコードを編集するだけなら読み込む必要はない。
- 編集元は `new-task` / `run-task` が `.claude/commands/`、サブエージェントが `.claude/agents/` である。`npm run gen:codex` で `.agents/skills/` と `.codex/agents/` を同期し、`npm run gen:codex:check` で確認する。自動生成の対象外である `playwright-cli` は直接編集する。
- スキルの説明には用途と適用場面を短く書く。本文には共通の制約と必要な参照先だけを置き、用途別の詳細は必要なときだけ参照先から読める構成にする。規約や手順は複製しない。

## 完了と報告

タスクは `tasks/<category>/task-<id>-<slug>/` に置き、`meta.yaml` の状態は `tasks:set` / `tasks:done` / `tasks:close` で更新する。通常の変更では、実装、確認結果を記したタスク文書、状態、索引を同じコミットに含める。`review.md` / `eval.md` は独立確認を実行した場合だけ、`impl.md` は判断・逸脱・未実行の確認・残リスクの記録が必要な場合だけ作る。

コミットメッセージは、Conventional Commitsに基づく日本語の件名、変更の理由と主な変更内容を示す日本語本文（段落分け・箇条書き可）、必要に応じた `Agent:` とタスクIDを示す `Refs:` フッターで構成する。初回は `npm run git:hooks:install` を実行する。詳細は [コミット規約](tasks/README.md#コミットメッセージ) を参照する。

最終報告では結果を先に述べ、変更点・確認結果・未実行事項・残る問題を簡潔に示す。該当しない検査の列挙や、求められていない次タスクの提案は不要とする。
