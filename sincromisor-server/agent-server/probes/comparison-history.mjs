/** 最終モデル要求と保存履歴を照合し、原稿混入・重複・音声の持ち越しを検出する。 */
import assert from "node:assert/strict";

function text(content) {
	if (typeof content === "string") return content;
	return content
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("");
}

export function checkRequest(turn, { fixture, content, history }) {
	assert(turn.requests.length, "モデル要求がない");
	const first = turn.requests[0].body;
	assert.equal(first.messages[0].role, "system");
	assert.equal(text(first.messages[0].content), fixture.system);
	assert.equal(first.tools.length, 1);
	const actual = structuredClone(first.tools[0].function);
	delete actual.parameters.$schema;
	// Zod/MCPは一要素enumを同義のconstへ変換する。原本には変換後を残す。
	if (actual.parameters.properties.room.const === "試験室") {
		delete actual.parameters.properties.room.const;
		actual.parameters.properties.room.enum = ["試験室"];
	}
	assert.deepEqual(actual, fixture.tools[0].function);
	if (history) {
		assert.equal(first.messages.length, history.length + 2);
		assert.deepEqual(
			first.messages
				.slice(1, -1)
				.map((m) => ({ role: m.role, content: text(m.content) })),
			history,
		);
	}
	const user = first.messages.at(-1);
	assert.equal(user.role, "user");
	if (typeof content === "string") assert.equal(text(user.content), content);
	else
		assert.deepEqual(
			user.content,
			content.map((part) => ({
				type: "input_audio",
				input_audio: { format: "wav", data: part.data },
			})),
		);
	// 過去の利用者メッセージには実転写だけを保存し、次の要求に音声を再投入しない。
	for (const message of first.messages.slice(0, -1)) {
		if (Array.isArray(message.content))
			assert(!message.content.some((p) => p.type === "input_audio"));
	}
	assert.deepEqual(
		first.messages
			.slice(0, -1)
			.filter((message) => message.role === "user")
			.map((message) => text(message.content)),
		turn.before
			.filter((message) => message.role === "user")
			.map((message) => text(message.content.parts)),
		"保存した利用者履歴が欠落・重複・変化している",
	);
	for (const request of turn.requests) {
		assert.equal(request.body.cache_prompt, false);
		for (const [key, value] of Object.entries(fixture.generation)) {
			assert.deepEqual(request.body[key], value);
		}
		// 同一ターンのツール結果を読む要求には、まだ元音声が必要。
		assert.deepEqual(
			request.body.messages.filter((message) => message.role === "user").at(-1),
			user,
		);
	}
}

export async function replaceAudioHistory(runtime, threadId, turn) {
	const beforeIds = new Set(turn.before.map((message) => message.id));
	const users = turn.after.filter(
		(message) => message.role === "user" && !beforeIds.has(message.id),
	);
	assert.equal(users.length, 1, "更新する音声メッセージを一意に特定できない");
	const target = users[0];
	const content = {
		format: 2,
		parts: [{ type: "text", text: turn.transcription.text }],
		// updateMessagesはcontentを併合するため、旧形式の音声添付も明示的に消す。
		experimental_attachments: [],
	};
	await runtime.memory.updateMessages({
		messages: [{ id: target.id, content }],
	});
	turn.replaced = await runtime.snapshot(threadId);
	const expected = turn.after.map((message) =>
		message.id === target.id ? { ...message, content } : message,
	);
	assert.deepEqual(turn.replaced, expected);
	turn.replacedUserId = target.id;
}
