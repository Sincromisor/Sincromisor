/** ダウンロードに失敗しても未検証のバイナリを実行・キャッシュしない。 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("配布ツールの版固定、検証、引数と更新失敗時のキャッシュ保持", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "wrapper-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "scripts"));
	copyFileSync(
		"scripts/sincromisor-config",
		join(dir, "scripts/sincromisor-config"),
	);
	writeFileSync(
		join(dir, "curl"),
		`#!/bin/sh
while [ "$1" != -o ]; do shift; done
case "$3" in */download/"$SINCROMISOR_CONFIG_VERSION"/*) ;; *) exit 2;; esac
[ "$FAIL" != network ] || exit 1
name=sincromisor-config-linux-amd64
printf '%s\\n' '#!/bin/sh' 'printf "<%s>" "$@"' >"$name"
if [ "$2" = checksums.txt ];then sha256sum "$name" >"$2";fi
if [ "$FAIL" = checksum ];then echo 'exit 0' >>"$name";fi
`,
		{ mode: 0o700 },
	);
	const run = (fail, update = "0", version = "v1") =>
		spawnSync("./scripts/sincromisor-config", ["doctor", "two words"], {
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				PATH: `${dir}:${process.env.PATH}`,
				SINCROMISOR_CONFIG_VERSION: version,
				SINCROMISOR_CONFIG_UPDATE: update,
				FAIL: fail,
			},
		});
	assert.notEqual(run("checksum").status, 0);
	assert.notEqual(run("network").status, 0);
	assert.equal(run("").stdout, "<doctor><two words>");
	assert.equal(run("network").status, 0);
	assert.notEqual(run("checksum", "1").status, 0);
	assert.equal(run("network").stdout, "<doctor><two words>");
	assert.notEqual(run("network", "0", "v2").status, 0);
	assert.notEqual(run("", "0", "../invalid").status, 0);
});
