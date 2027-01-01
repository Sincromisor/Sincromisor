/** 読みと合成に同じ精度を使い、実行時には検証済みのローカル資材だけを渡す。 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "chibi-runtime";
import { load as loadTts } from "chibi-runtime/tts";
import { load as loadYomi } from "chibi-runtime/yomi";

async function asset(name) {
	const { file } = resolve(name);
	const bytes = await readFile(new URL(file.file, import.meta.url));
	if (
		bytes.length !== file.size ||
		createHash("sha256").update(bytes).digest("hex") !== file.sha256
	) {
		throw new Error("Invalid chibi model data");
	}
	return bytes;
}

export async function loadSpeaker(precision) {
	if (!["int4", "int8"].includes(precision))
		throw new Error("Invalid chibi precision");
	const words = (await asset("chibi-yomi:words")).toString("utf8");
	const reader = await loadYomi(await asset(`chibi-yomi:${precision}`), {
		words,
	});
	return loadTts(await asset(`chibi-tts:${precision}`), { reader });
}
