# タスク管理

この文書は、Sincromisor のタスク管理、成果物、検証、コミットの基本運用手順を定める。特定条件の詳細規定は次の参照文書に分離している。

- [公開成果物と非公開検証原本](publication-boundary.md): 開発用デプロイ環境・閲覧制限情報・大容量検証原本の分離規則
- [コミットメッセージ詳細規約](commit-convention.md): 型・対象範囲の一覧、本文とトレーラーの書き方、破壊的変更表記、記載例
- [評価・障害対応・専用ワークツリー・旧形式互換](workflow-reference.md): 評価タスクの完了判断、失敗時の調査手順、専用ワークツリー運用、旧形式ID互換
- [Codex CLI対応](codex-cli.md): Codex用の生成手順・対応関係・実行環境による差分
- [タスク起票チェックリスト](AUTHORING-CHECKLIST.md): 外部境界・高リスク変更の追加確認と自律補完の基準

## 基本方針

- この仕組みは作業を前へ進めるために使う。趣味の個人開発として、通常の変更は最小の実装、対象を絞った確認、1コミットで完了させる。
- タスクは 1 タスク = 1 ディレクトリで管理する。進行中タスクの全体一覧は [tasks/index.md](index.md) を参照する。
- 作業状態は物理ディレクトリではなく `meta.yaml` の `status` で管理する。
- 設計の現在仕様は `documents/design/` に置き、作業ログを設計本文へ溜め込まない。
- 実装、設定、Docker Compose、設計文書は必要に応じて同じタスク内で同期する。
- 実行した確認、実行できなかった確認、残リスクは `task.md` と最終報告に記録し、コミット本文には未実行の確認や実際の残リスクがある場合だけ簡潔に記す。独立評価や非自明な判断がある場合だけ `impl.md` または `eval.md` を使う。
- 作業完了時はユーザーに作業概要、結果、確認結果、未実行の確認、特記事項を簡潔に報告する。
- 最低限、1 タスク 1 コミットを基本とする。コミットメッセージは Conventional Commits を基に書き、関連するタスク ID をフッターの `Refs:` に含める。
- 説明文、見出し、表の列名、タスク名は一般的な日本語で書く。コマンド名、ファイル名、設定キー、識別子、規格名、固有の状態値など、正確な原表記が必要な語だけを英語で残す。詳細は [Markdown規約](../documents/rules/coding-md.md) に従う。

## コミットメッセージ

コミットは [Conventional Commits 1.0.0](https://www.conventionalcommits.org/ja/v1.0.0/)（2026-09-02参照）に基づく。型・対象範囲の一覧、本文とトレーラーの書き方、破壊的変更、具体的な記載例は [コミットメッセージ詳細規約](commit-convention.md) を参照する。

```text
<type>(<scope>): <要約>

<本文: 変更の理由と主な変更内容を日本語で記載（段落分け・箇条書き可）>

Agent: <ハーネス名> [<バージョン>] [(<モデル名>)]
Refs: task-260601153000-example
```

- `type` は英語小文字、`要約` は日本語で書き、原則として `scope` を付ける。
- 本文には変更の理由と主な変更内容（設計判断を含む）を日本語で書く。変更量に応じて複数段落や箇条書き（`- `）を使ってよい。通過した定型確認コマンドの列挙や「既知の残リスクはない」の定型句は省き、破壊的変更の影響・未実行の確認・実際の残リスクがある場合だけ記載する。
- エージェントがコミットする場合は、任意の `Agent:` フッターにハーネス名・バージョン・モデル名を1行で記録する（例: `Agent: Antigravity (Gemini 4 Carbon)`。フック有効時は既知ハーネスのバージョン等を自動補完し、手動コミットでは省略できる）。
- 関連タスクがある場合は `Refs:` に実在する正規タスク ID を書く（旧形式の `Refs: TASK-...` も互換許容）。フッターには `Refs:`、`Agent:`、`BREAKING CHANGE:`、および Git 標準の署名項目だけを置く。
- 初回は `npm run git:hooks:install` を実行し、コミット後も `npm run git:commit:check` で検査できる。

## レイアウト

```text
tasks/
  index.md
  <category>/
    task-<id>-<slug>/
      task.md
      meta.yaml
    index.md
```

`tasks:new` は `task.md` と `meta.yaml` だけを生成し、`tasks:check` もこの2ファイルを必須とする。`review.md`、`impl.md`、`eval.md`、`acceptance/`、`artifacts/` は実際の記録・成果物が必要になったときに作る。空の雛形や `.gitkeep` は作らない。

- `<category>` は責務が分かる kebab-case、`<id>` は `%y%m%d%H%M%S`、`<slug>` は英数字とハイフンとし、正規 ID は `task-<id>-<slug>` とする。
- `tasks/index.md`（全カテゴリ横断の進行中一覧とカテゴリ別集計）と各 `<category>/index.md` は `tasks:index` が自動生成する。AUTOGEN ブロック内は手で編集しない。

### 新規起票の標準カテゴリ

新規タスクは以下の9カテゴリから主な責務に合うものを選ぶ。

| カテゴリ              | 主な責務                             |
| --------------------- | ------------------------------------ |
| `backend`             | 下流サービス・サーバー共通           |
| `frontend`            | UI・キャラクター・フロントエンド開発 |
| `sincro-rtc`          | RTC・音声パイプライン調停            |
| `infrastructure`      | 構成・デプロイ・起動基盤             |
| `documentation`       | 設計・文書                           |
| `task-management`     | タスク管理・エージェント手順         |
| `performance`         | 横断的な性能改善                     |
| `bug`                 | 横断的な障害修正・診断               |
| `dependency-security` | 依存関係・セキュリティ               |

旧17カテゴリへの新規起票は凍結し、`tasks:new` が推奨カテゴリを案内する。既存タスクの配置と参照は維持する。意図的なカテゴリ新設には引き続き `--allow-new-category` が必要である。

## ファイルの役割

通常タスクは、親エージェントが現在のワークツリーで `task.md` に沿って実装し、変更範囲に対応する確認を行う。`review.md` と `eval.md` は独立確認を求められた場合または高リスク変更でのみ記録し、`impl.md` は設計判断・逸脱・未実行の確認・残リスクがある場合だけ簡潔に使う（コミット内容を複製しない）。

| ファイル      | 書き手                       | 役割                                                     |
| ------------- | ---------------------------- | -------------------------------------------------------- |
| `task.md`     | 起票者 / 親エージェント      | タスク仕様、変更範囲、受け入れ条件。レビュー後は原則固定 |
| `meta.yaml`   | 親エージェント               | 作業状態などの管理情報。`tasks:set` / `tasks:done` 更新  |
| `review.md`   | レビュー担当サブエージェント | 実装前レビュー、承認可否、リスク、確認観点               |
| `impl.md`     | 実装担当                     | 必要な判断、逸脱、未実行の確認、残リスク                 |
| `eval.md`     | 評価担当サブエージェント     | 独立評価、品質ゲート結果、PASS / FAIL                    |
| `acceptance/` | 評価担当サブエージェント     | 独立検証用の補助ファイル                                 |
| `artifacts/`  | 各担当                       | 公開範囲を満たす集計 JSON、CSV、再現手順、調査メモ       |

### 起票時の実装可能性

起票者は現在の HEAD と関連コードを確認し、問題、最小の完了状態、変更範囲、確認方法だけを `task.md` に書く。必須要件はユーザー要求、既存契約、再現済み不具合、安全性、実行上の制約のいずれかを根拠とし、根拠のない性能値・負荷試験・複数環境・網羅率を必須にしない。外部境界や高リスク変更の確認、自律補完は [タスク起票チェックリスト](AUTHORING-CHECKLIST.md) に従う。

### 調査・比較・評価タスクの完了判断

調査・比較・評価は、開発者1名の趣味開発に見合う軽量な設計を基本とし、自動確認と代表的な実入力・全体資源比率から前向きに意思決定できる形で進める。環境依存が大きい実機計測や大規模な人手収録・試聴は完了ゲートに置かず、設定による調整や必要時のスポット確認へ委ねる。詳細な方針は [調査・比較・評価タスクの完了判断](workflow-reference.md#調査比較評価タスクの完了判断) に従う。

### 公開成果物と非公開検証原本

Gitで追跡するすべてのファイル（タスク名・`meta.yaml`・索引・本文・添付資料）とコミット文面は公開情報として扱う。開発用デプロイ環境の構成・運用履歴（伏字化や集計を含む）、Dependabot等の閲覧制限がある調査結果、実写動画・画像・未加工再生記録・5 MiB超の成果物は公開リポジトリに含めない。記録前とステージ後に必ず [公開成果物と非公開検証原本](publication-boundary.md) の全規定を確認する。

## meta.yaml

`meta.yaml` は手で編集せず、`tasks:set`、`tasks:done`、`tasks:close` で更新する。2026-08-24 以降に作成するタスク名には内容を説明する日本語を含める。

### 状態

| 状態         | 意味                                           |
| ------------ | ---------------------------------------------- |
| `open`       | 未完。着手前、実装中、または FAIL 後の継続対象 |
| `blocked`    | 外部要因、依存、意思決定待ちで停止中           |
| `done`       | PASS 判定で完了処理済み                        |
| `cancelled`  | 後継なしで取りやめ                             |
| `superseded` | 後継タスクに置き換え                           |

- 終端状態（`done`, `cancelled`, `superseded`）に移ると、未指定時は当日の `closed_at` が自動設定される。
- `blocked` では必要に応じて `blocked_reason` に停止理由・解除条件を記録する（他状態へ移ると自動消去）。
- `review` は `APPROVED` | `NEEDS_REVISION`、`verdict` は `PASS` | `FAIL` とし、`superseded` では `superseded_by` に後継 ID を設定する。
- `depends_on` と `superseded_by` の循環参照、および非終端タスクから `cancelled` / `superseded` タスクへの依存は `tasks:check` で拒否する。

### 失敗時の調査と継続

今回の差分が原因で受け入れ条件・セキュリティ・データ損失・公開契約・本番切替に関わる確認が失敗した場合は停止条件とし、原因特定・修正・再検証なしに `done / PASS` にしない。変更前からの対象外不整合は警告として報告し完了できる。高リスク時の証拠保全や移管条件の詳細は [失敗時の調査と継続](workflow-reference.md#失敗時の調査と継続) に従う。

## 旧形式の ID

新規のタスク参照と TODO（`TODO(task-<id>-<slug>): <内容>`）では正規 ID を使う。旧 `TASK-...` ID や移行済みタスクの互換メタデータの扱いは [旧形式の ID](workflow-reference.md#旧形式の-id) を参照する。

## スクリプト

リポジトリルートで実行する。

| コマンド                                                                    | 用途                                                                                       |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `npm run help [-- <検索語>]`                                                | 用途別の npm scripts 一覧を表示する（キーワード絞り込み可）                                |
| `npm run tasks:new -- <category> "<title>" [--slug=<slug>] [--depends=a,b]` | 新規タスクを作る（新設カテゴリは `--allow-new-category` が必要）                           |
| `npm run tasks:set -- <task-dir> key=value ...`                             | `meta.yaml` を一定の形式で更新する                                                         |
| `npm run tasks:done -- <task-dir> [attempts=1]`                             | 通常変更の完了準備（状態更新・タスクMarkdown整形・索引更新・検査）を一括実行する           |
| `npm run tasks:index` / `npm run tasks:index:check`                         | ルート `tasks/index.md` とカテゴリ別 `index.md` を生成 / 最新か検証する                    |
| `npm run tasks:check`                                                       | タスクディレクトリ・`meta.yaml`・依存グラフ・非公開成果物混入を検証する                    |
| `npm run test:scripts`                                                      | タスク管理・周辺スクリプトの単体テストを一括実行する                                       |
| `npm run tasks:next [-- --category=<category>]`                             | 依存が解けて実行できる次タスクを表示する（カテゴリ絞り込み可）                             |
| `npm run check:structure [-- --frontend] [-- --base <commit>]`              | フロントエンド TS/TSX・Python・Go の変更ファイルに対し構造上限・例外純増・禁止名を検査する |
| `npm run check:links [-- --check\|--apply]`                                 | 壊れた Markdown 相対リンク・見出しアンカーを表示 / 検査 / 修復適用する                     |
| `npm run tasks:metrics [-- --category=<category>] [-- --all]`               | タスクの所要時間とエージェント実績を集計する（進行中＋直近完了、移行統計分離）             |
| `npm run tasks:close -- <task-dir> verdict=PASS attempts=1`                 | 専用ワークツリー経路で自タスクディレクトリの完了処理コミットを行う                         |
| `npm run tasks:reindex`                                                     | ルート・全カテゴリ `index.md` を再生成し、変更があればコミットする                         |
| `npm run eval:worktree -- add <sha> [--branch codex/<task-id>]`             | 評価用または実装用の隔離ワークツリーを作る                                                 |
| `npm run eval:worktree -- remove <path> [--discard]`                        | 一時ワークツリーを削除する（未コミット変更がある場合は既定で拒否）                         |
| `npm run eval:worktree -- prune-branches [--apply]`                         | マージ済みかつ未使用の `codex/*` ブランチを一覧表示・削除する                              |
| `npm run gate`                                                              | `package.json` の `gateSteps` をキャッシュ付きで実行する                                   |
| `npm run git:hooks:install` / `npm run git:commit:check`                    | Gitフック（`Agent:` 補完・コミット検査）の有効化 / コミット文面の検査を行う                |
| `npm run gen:codex` / `npm run gen:codex:check`                             | `.claude/` から `.agents/skills/` と `.codex/` を生成 / 同期検証する                       |

## 作業経路とブランチ

| 区分         | 対象                                                                           | 標準経路                                                                         |
| ------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| 通常変更     | 単一領域の局所変更                                                             | 現在のワークツリーで直接実装、対象確認、`tasks:done` を経て索引を含む1コミット   |
| 統合変更     | 複数コンポーネント、設定、文書の同期                                           | 必要な結合確認。並行作業や未コミット変更との分離が必要な場合だけ専用ワークツリー |
| 高リスク変更 | セキュリティ、データ損失、公開通信契約、本番切替、複数の所有者が関わる状態機械 | 専用ワークツリー、独立レビュー・評価、全体ゲートと必要な実環境確認               |

通常変更では確認結果を `task.md` に記したうえで `npm run tasks:done -- <task-dir>` を実行し、実装差分・文書・タスク状態・索引を1コミットにまとめる。専用ワークツリーでのブランチ作成・マージ・`tasks:close`・`tasks:reindex` の手順は [専用ワークツリーの運用手順](workflow-reference.md#専用ワークツリーの運用手順) を参照する。

## エージェント作業手順

タスク用スキルとサブエージェントの原本は `.claude/`（`commands/new-task.md`、`commands/run-task.md`、`agents/*.md`）であり、編集後は `npm run gen:codex` で `.agents/skills/` と `.codex/` を同期する（`.agents/skills/playwright-cli/` は直接編集）。上流との差分は [.agents/CUSTOMIZATIONS.md](../.agents/CUSTOMIZATIONS.md) に記録する。

- 本番コードの変更では [ソースコードコメント品質](../documents/rules/source-comments.md) に従い、変更箇所と理解に直接必要な範囲のコメントを点検・解消して最終報告に `コメント点検: PASS` と記す（通常変更では別の監査台帳を作らない）。
- コミット前後に `git status --short -- <task-dir>` で未追跡ファイルや不要な空ファイルがないか確認し、差分と確認結果から簡潔に報告する。

## 確認コマンド

通常の `npm run check:md` / `npm run format:md` は、タスク以外の従来対象、タスク索引・直下文書、進行中タスク（`open` / `blocked`）、Gitで変更・追加されたタスクMarkdownを対象とする。完了済みタスクの未変更文書も含めて検査・整形する場合は `npm run check:md -- --all` / `npm run format:md -- --all` を使う。

通常は変更ファイルと影響を受けるパッケージ・テストに絞って確認する。横断変更や対象確認だけでは回帰を検出できない場合に範囲を広げる。

- 言語別の対象確認は [TypeScript](../documents/rules/coding-ts.md#2-静的検査--フォーマッタ--コミット前チェック)、[Python](../documents/rules/coding-py.md#2-静的検査--フォーマッタ--コミット前チェック)、[Go](../documents/rules/coding-go.md#2-整形--静的検査--コミット前チェック)、[C++](../documents/rules/coding-cpp.md#2-整形--静的検査--コミット前チェック)、[Markdown](../documents/rules/coding-md.md#2-静的検査--フォーマッタ--コミット前確認) を参照する。本番コード変更時は `npm run check:structure` を実行する（基準は [コード構造ルール](../documents/rules/code-structure.md#変更ファイルの構造検査)）。
- タスク管理のみの変更では `npm run tasks:check`、`npm run tasks:index:check`、スクリプト変更時は `npm run test:scripts` を実行する。
- Compose の確認・起動は [Docker Compose管理ルール](../documents/rules/docker-compose.md) に従い、文書の確認だけのためにサービスを起動しない。

### インフラ補助スクリプトとテスト

`scripts/` はリポジトリの開発・検査・配布・運用管理を自動化する共通の入口とし、インフラ関連のテストは `scripts/tests/` 配下の用途別ディレクトリへ置く。利用者や開発者が個別の準備・素材生成に使うツールは `utils/` に置く。

- `npm run test:infra` は `scripts/tests/unit/` 配下の、Docker CLIもデーモンも不要な単体テストを実行する。
- `npm run test:infra:compose` は `scripts/tests/compose/` 配下の、Docker Compose CLIを使って構成を検査するテストを実行する。デーモンへの接続は不要。
- `npm run test:infra:integration` は `scripts/tests/integration/` 配下の、実コンテナを使う結合テストを順次実行する。Dockerデーモンへの接続、各テストが指定するイメージや補助ツールなどを準備する。実行前に [Docker Compose管理ルール](../documents/rules/docker-compose.md) を確認する。

テストを追加するときは必要な実行環境を確認し、対応する `scripts/tests/{unit,compose,integration}/` ディレクトリへ `*.test.mjs` として配置する。

現役の個別ツールは以下の手順から利用する。

- [再生サンプルの書き出し](../sincromisor-server/sincro-rtc/README.md)（`utils/export_playback_sample.py`）
- [固有名詞辞書の権限調整](../documents/guides/proper-noun-dictionary.md)（`utils/setup/proper_noun_dictionary.sh`）
- [WSL2開発環境の導入](../utils/setup-devenv/README.md)（`utils/setup-devenv/`）

### Biomeの警告の扱い

Biomeの `warn` はコードを見直すための助言であり、警告があることだけを理由に必須確認の失敗や残リスクとは扱わない。変更箇所で新規・増加した警告は内容を確認し、理解や変更のしやすさを改善できる場合に整理する。数値を下げるだけの関数分割や、警告を消すためだけの抑制・閾値変更は行わない。具体的な不具合・契約違反・保守上の支障がなければ、警告の有無や件数をコミット本文・最終報告・タスク成果物へ毎回記載する必要はなく、警告だけを理由とする別タスク起票も不要とする（検査を失敗させるエラーや必須要件違反は従来どおり修正し、検査結果を偽って警告ゼロと報告しない）。

### 3 点ゲート

全体ゲート（`npm run gate`）はフロントエンドの `check`（全体 Markdown 検査を含む）、`build`、`test` を実行するため、高リスク変更や横断変更に使い、通常変更の完了判定には使わない。変更範囲外の既存不整合で失敗した場合は該当パスを警告として報告し、今回の差分が悪化させていないことを対象確認で示す。
