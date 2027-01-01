/** ビルド時だけ、固定したカタログの版とサイズ・SHA-256を照合して配置する。 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fetchModel, resolve } from "chibi-runtime";

for (const name of [
	"chibi-tts:int4",
	"chibi-tts:int8",
	"chibi-yomi:int4",
	"chibi-yomi:int8",
	"chibi-yomi:words",
]) {
	const target = resolve(name).file.file;
	await mkdir(dirname(target), { recursive: true });
	await writeFile(target, await fetchModel(name, { cache: false }));
}
