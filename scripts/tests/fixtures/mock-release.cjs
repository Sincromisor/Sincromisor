/** 公開途中の状態を模擬し、下書き・公開済み資産を再実行で引き継ぐ。 */
const fs = require("node:fs");
const path = require("node:path");
module.exports = (args, sha, mode) => {
	const file = path.join(path.dirname(process.env.CALLS), "release.json");
	const releases = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
	if (args.at(-1).includes("/commits/")) {
		console.log(JSON.stringify({ sha: mode === "missing-sha" ? "" : sha }));
	} else if (args[0] === "release") {
		const [, action, tag] = args;
		if (action === "create") {
			if (
				mode === "fail-gh" ||
				releases[tag] ||
				args[args.indexOf("--target") + 1] !== sha
			)
				process.exit(1);
			releases[tag] = {
				tag_name: tag,
				draft: true,
				target_commitish: sha,
				assets: [],
			};
		}
		const current = releases[tag];
		if (action === "edit") current.draft = false;
		for (const arg of args.filter((arg) => arg.includes("/config-releases/"))) {
			current.assets.push({
				name: path.basename(arg),
				id: Object.values(releases).flatMap((r) => r.assets).length + 1,
				data: fs.readFileSync(arg, "utf8"),
			});
			if (mode === "partial") {
				fs.writeFileSync(file, JSON.stringify(releases));
				process.exit(1);
			}
		}
		fs.writeFileSync(file, JSON.stringify(releases));
	} else if (args.at(-1).includes("matching-refs")) {
		const tag = args.at(-1).split("/").at(-1);
		console.log(
			JSON.stringify(
				releases[tag] && !releases[tag].draft
					? [
							{
								ref: `refs/tags/${tag}`,
								object: { sha: mode === "other-tag" ? "different" : sha },
							},
						]
					: [],
			),
		);
	} else if (args.includes("Accept: application/octet-stream")) {
		const id = Number(args[1].split("/").at(-1));
		const asset = Object.values(releases)
			.flatMap((r) => r.assets)
			.find((a) => a.id === id);
		process.stdout.write(mode === "other-binary" ? "different" : asset.data);
	} else console.log(JSON.stringify([Object.values(releases)]));
};
