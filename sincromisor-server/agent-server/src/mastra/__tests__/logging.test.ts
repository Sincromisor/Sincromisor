/** 実Pino出力で1行JSON、本文切替、秘密の除去とthread対応を確認する。 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { conversationId } from "../logging.js";

test("共通項目と診断属性を保持し、無効時の本文と常時の秘密を出さない", () => {
	for (const enabled of [true, false]) {
		const result = spawnSync(
			process.execPath,
			[
				"--import",
				"tsx",
				"--input-type=module",
				"-e",
				`
import {createServiceLogger} from './src/mastra/logging.ts';
const logger=createServiceLogger(${enabled});
logger.info('MCP tool succeeded', {event:'mcp_tool_finished', session_id:'session-a', duration_ms:12, text:'テスト用本文\\n次行', headers:{Authorization:'Bearer private-token'}, error:new Error('private-token')});
logger.child({authorization:'private-token', request:{body:'テスト用本文'}}).error('private-token テスト用本文');
`,
			],
			{ encoding: "utf8" },
		);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stderr, "");
		assert(!result.stdout.includes("private-token"));
		assert.equal(result.stdout.includes("テスト用本文"), enabled);
		const rows = result.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.equal(rows.length, 2);
		assert.equal(rows[0].level, "info");
		assert.equal(rows[0].session_id, "session-a");
		assert.equal(rows[0].duration_ms, 12);
		assert(rows[0].timestamp);
	}
});

test("Pythonのthreadだけからsession_idを得る", () => {
	assert.equal(
		conversationId({ memory: { thread: "sincromisor:session-a" } }),
		"session-a",
	);
	for (const body of [
		null,
		{},
		{ memory: { thread: "studio-private-input" } },
		{ memory: { thread: "sincromisor:日本語本文" } },
	])
		assert.equal(conversationId(body), undefined);
});

test("親・子・ライブラリの診断値を実PinoのJSONで選別する", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			"tsx",
			"--input-type=module",
			"-e",
			`
import {createServiceLogger, routeLibraryConsoleLogs} from './src/mastra/logging.ts';
import {ConsoleLogger} from '@mastra/core/logger';
const logger=createServiceLogger(false);
logger.error('Runtime operation', {exception_type:'AI_APICallError', http_status:503, error_code:'ECONNREFUSED'});
logger.child({exception_type:'private-name', error_code:'private-code', http_status:Infinity}).error('private-message');
routeLibraryConsoleLogs(logger);
new ConsoleLogger().error('private-library-message', {error:Object.assign(new Error('private-password'), {name:'LibsqlError',code:'SQLITE_FULL'}), url:'private-url'});
`,
		],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stderr, "");
	assert(!result.stdout.includes("private-"));
	const rows = result.stdout
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(rows.length, 3);
	assert.equal(rows[0].exception_type, "AI_APICallError");
	assert.equal(rows[0].http_status, 503);
	assert.equal(rows[0].error_code, "ECONNREFUSED");
	assert.equal(rows[1].exception_type, "unknown");
	assert.equal(rows[1].error_code, "unknown");
	assert.equal(rows[1].http_status, undefined);
	assert.equal(rows[2].event, "library_log");
	assert.equal(rows[2].exception_type, "LibsqlError");
	assert.equal(rows[2].error_code, "SQLITE_FULL");
});

test("記憶統合イベントの許可属性のみを記録し、本文と記憶用APIキーを除外する", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			"tsx",
			"--input-type=module",
			"-e",
			`
import {createServiceLogger} from './src/mastra/logging.ts';
const logger=createServiceLogger(false);
logger.info('Family memory consolidation succeeded', {
	event: 'family_memory_consolidate',
	outcome: 'success',
	processed_count: 3,
	added_count: 2,
	updated_count: 1,
	deleted_count: 1,
	uses_dedicated_llm: true,
	duration_ms: 42,
	content: '秘密の家族記憶本文',
	apiKey: 'sk-private-memory-key',
	url: 'https://secret.example.test/v1?key=private',
});
logger.warn('Family memory consolidation skipped', {
	event: 'family_memory_consolidate',
	outcome: 'skipped',
	reason: 'invalid_json',
	processed_count: 1,
	retry_count: 1,
	uses_dedicated_llm: false,
	duration_ms: 15,
	rawOutput: '会話本文リーク',
});
`,
		],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stderr, "");
	assert(!result.stdout.includes("秘密の家族記憶本文"));
	assert(!result.stdout.includes("sk-private-memory-key"));
	assert(!result.stdout.includes("secret.example.test"));
	assert(!result.stdout.includes("会話本文リーク"));
	const rows = result.stdout
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(rows.length, 2);
	assert.equal(rows[0].message, "Family memory consolidation succeeded");
	assert.equal(rows[0].event, "family_memory_consolidate");
	assert.equal(rows[0].processed_count, 3);
	assert.equal(rows[0].added_count, 2);
	assert.equal(rows[0].updated_count, 1);
	assert.equal(rows[0].deleted_count, 1);
	assert.equal(rows[0].uses_dedicated_llm, true);
	assert.equal(rows[1].message, "Family memory consolidation skipped");
	assert.equal(rows[1].reason, "invalid_json");
	assert.equal(rows[1].retry_count, 1);
});
