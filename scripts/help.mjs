#!/usr/bin/env node
/**
 * ルート package.json の npm scripts を用途別に一覧表示するヘルプCLI。
 *
 *   npm run help              # 全カテゴリを表示
 *   npm run help -- <検索語>  # カテゴリ名・コマンド名・説明で絞り込み
 */
import { pathToFileURL } from "node:url";

/** npm の自動ライフサイクルフックは直接叩く一覧から除外する。 */
export const IGNORED_SCRIPTS = new Set(["preinstall"]);

/**
 * package.json の scripts に対応するカテゴリ別のコマンド定義。
 * 実体との乖離を防ぐため、scripts/__tests__/help.test.mjs で package.json との一致を検証する。
 */
export const HELP_SECTIONS = [
	{
		title: "フロントエンド開発",
		commands: [
			["dev", "フロントエンド開発サーバーを起動する"],
			["build", "素材準備・型検査・Viteビルドを実行する"],
			["typecheck", "TypeScriptの型検査を行う（監視は -- --watch）"],
			["assets:prepare", "MediaPipe等の静的アセットを配置する"],
		],
	},
	{
		title: "品質検査・整形",
		commands: [
			["check", "フロントエンドBiome検査とMarkdown検査を実行する"],
			["check:md", "対象Markdownを検査する（全量は -- --all）"],
			[
				"check:structure",
				"変更ファイルの構造上限・禁止名を検査する（フロントのみは -- --frontend）",
			],
			[
				"check:links",
				"Markdownの相対リンク・見出しアンカーを検査・修復する（-- --check / --apply）",
			],
			["format", "フロントエンドとMarkdownを自動整形する"],
			["format:md", "対象Markdownを整形する（全量は -- --all）"],
			[
				"gate",
				"3点全体ゲート（check / build / test）をキャッシュ付きで実行する",
			],
		],
	},
	{
		title: "テスト",
		commands: [
			["test", "フロントエンドのVitest単体テストを実行する"],
			["test:scripts", "タスク管理・補助スクリプトの単体テストを実行する"],
			["test:infra", "Docker不要のインフラ単体テストを実行する"],
			["test:infra:compose", "Docker Compose CLIによる構成検査を実行する"],
			[
				"test:infra:integration",
				"実コンテナを使うインフラ結合テストを順次実行する",
			],
		],
	},
	{
		title: "ブラウザー操作・Playwright",
		commands: [
			[
				"browser",
				"Playwright CLIを直接実行する（例: npm run browser -- --help）",
			],
			["browser:install", "Playwright用のChromeを導入する"],
			["browser:test", "Playwright画面テストを実行する"],
			["browser:test:css", "CSSカスケード・描画のPlaywrightテストを実行する"],
			[
				"browser:test:security",
				"ブラウザーサンドボックス設定の安全性を検証する",
			],
		],
	},
	{
		title: "コンテナイメージ・公開",
		commands: [
			[
				"images:build",
				"現在コミットから全自作イメージを履歴タグ付きでビルドする",
			],
			[
				"images:build:local",
				"作業ツリーから指定サービスだけを容量検査付きでローカルビルドする（-- <サービス名...>）",
			],
			["images:release", "ビルド済みの履歴タグをGHCRへ公開する"],
			[
				"images:storage",
				"Dockerイメージの取得・容量検査・自動回収管理を行う（-- pull / maintain / enable / disable / confirm）",
			],
			["images:audit", "ローカルイメージとビルドキャッシュを分類・棚卸しする"],
		],
	},
	{
		title: "タスク管理",
		commands: [
			["tasks:new", '新規タスクを作成する（-- <category> "<title>"）'],
			["tasks:next", "依存が解けて着手できるタスクを表示する"],
			["tasks:set", "タスクの meta.yaml を更新する"],
			[
				"tasks:done",
				"通常変更の完了準備（状態更新・整形・索引・検査）を一括実行する",
			],
			["tasks:check", "タスク構成・依存グラフ・非公開成果物混入を検証する"],
			["tasks:index", "tasks/index.md とカテゴリ別索引を再生成する"],
			["tasks:index:check", "タスク索引が最新か検証する"],
			["tasks:metrics", "タスク所要時間とエージェント実績を集計する"],
			["tasks:close", "専用ワークツリー経路で自タスクの完了コミットを作成する"],
			["tasks:reindex", "タスク索引を再生成し、差分があればコミットする"],
		],
	},
	{
		title: "エージェント・Git・補助",
		commands: [
			["eval:worktree", "隔離ワークツリーの作成・削除・ブランチ整理を行う"],
			["gen:codex", ".claude/ から .agents/ と .codex/ を同期生成する"],
			["gen:codex:check", ".agents/ と .codex/ の生成同期を検証する"],
			["git:hooks:install", ".githooks のGitフックを有効化する"],
			["git:commit:check", "コミットメッセージ規約を検証する"],
			["help", "このコマンド一覧を表示する（絞り込みは -- <検索語>）"],
		],
	},
];

/** 用途別コマンド一覧を整形して文字列で返す。filter 指定時は該当項目のみ抽出する。 */
export function formatHelp(filter = "") {
	const needle = filter.trim().toLowerCase();
	const filteredSections = HELP_SECTIONS.map((section) => {
		if (!needle || section.title.toLowerCase().includes(needle)) {
			return section;
		}
		const commands = section.commands.filter(
			([name, desc]) =>
				name.toLowerCase().includes(needle) ||
				desc.toLowerCase().includes(needle),
		);
		return { ...section, commands };
	}).filter((section) => section.commands.length > 0);

	if (filteredSections.length === 0) {
		return `該当するコマンドがありません: ${filter}\n全一覧は npm run help で確認できます。`;
	}

	const maxNameLength = Math.max(
		...filteredSections.flatMap((section) =>
			section.commands.map(([name]) => name.length),
		),
	);
	const lines = [
		"Sincromisor コマンド一覧（リポジトリルートで npm run <名前> を実行）",
	];
	for (const section of filteredSections) {
		lines.push("", `■ ${section.title}`);
		for (const [name, desc] of section.commands) {
			lines.push(`  ${name.padEnd(maxNameLength)}  ${desc}`);
		}
	}
	return lines.join("\n");
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const filter = process.argv.slice(2).join(" ");
	console.log(formatHelp(filter));
}
