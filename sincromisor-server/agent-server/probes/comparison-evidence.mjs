/** 生モデル応答・MCP結果・保存済み履歴を照合し、輸送成功と品質を分離する。 */
import assert from "node:assert/strict";
import { z } from "zod";

function text(content) {
	if (typeof content === "string") return content;
	return (content ?? [])
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("");
}

function storedTools(messages) {
	return messages
		.flatMap((message) => message.content.parts)
		.filter((part) => part.type === "tool-invocation")
		.map((part) => part.toolInvocation);
}

function checkStoredHistory(messages, stored) {
	assert.equal(
		messages
			.filter((message) => message.role === "assistant")
			.map((message) => text(message.content))
			.join(""),
		stored
			.filter((message) => message.role === "assistant")
			.map((message) => text(message.content.parts))
			.join(""),
		"過去の応答本文が変わっている",
	);
	const tools = storedTools(stored);
	const calls = messages.flatMap((message) => message.tool_calls ?? []);
	assert.deepEqual(
		calls.map((call) => ({
			id: call.id,
			name: call.function.name,
			args: JSON.parse(call.function.arguments),
		})),
		tools.map((tool) => ({
			id: tool.toolCallId,
			name: tool.toolName,
			args: tool.args,
		})),
	);
	const results = messages.filter((message) => message.role === "tool");
	assert.deepEqual(
		results.map((message) => ({
			id: message.tool_call_id,
			result: JSON.parse(message.content),
		})),
		tools.map((tool) => ({ id: tool.toolCallId, result: tool.result })),
	);
}

function rawResponse(request) {
	const calls = new Map();
	let output = "";
	let finish;
	let timings;
	for (const { event } of request.events) {
		if (event.timings) timings = event.timings;
		for (const choice of event.choices ?? []) {
			if (choice.finish_reason) finish = choice.finish_reason;
			output += choice.delta?.content ?? "";
			for (const part of choice.delta?.tool_calls ?? []) {
				const call = calls.get(part.index) ?? {
					id: "",
					name: "",
					arguments: "",
				};
				call.id += part.id ?? "";
				call.name += part.function?.name ?? "";
				call.arguments += part.function?.arguments ?? "";
				calls.set(part.index, call);
			}
		}
	}
	assert(!request.error, request.error);
	assert(["stop", "tool_calls"].includes(finish), `生成の終了理由: ${finish}`);
	assert(timings, "入力・生成量がない");
	assert.equal(timings.cache_n, 0);
	assert(timings.prompt_n + timings.predicted_n <= 4096, "文脈上限を超えた");
	return { output, calls: [...calls.values()] };
}

export function checkEvidence(turn) {
	checkStoredHistory(turn.requests[0].body.messages.slice(0, -1), turn.before);
	const raw = turn.requests.map(rawResponse);
	assert.equal(raw.map((response) => response.output).join(""), turn.text);
	const oldIds = new Set(turn.before.map((message) => message.id));
	const added = turn.after.filter((message) => !oldIds.has(message.id));
	assert.equal(added.filter((message) => message.role === "user").length, 1);
	assert.equal(
		added
			.filter((message) => message.role === "assistant")
			.map((message) => text(message.content.parts))
			.join(""),
		turn.text,
	);
	const tools = storedTools(added);
	const calls = raw.flatMap((response) => response.calls);
	assert.deepEqual(
		tools.map((tool) => ({
			id: tool.toolCallId,
			name: tool.toolName,
			args: tool.args,
		})),
		calls.map((call) => ({
			id: call.id,
			name: call.name,
			args: JSON.parse(call.arguments),
		})),
	);
	assert.deepEqual(
		tools.filter((tool) => !tool.result.error).map((tool) => tool.args),
		turn.calls.map((call) => call.args),
	);
	turn.rejectedCalls = [];
	for (const tool of tools) {
		assert.equal(tool.state, "result");
		if (tool.result.error) {
			// 入力検証で止まった要求もモデルの判断として残し、会話の継続を確認する。
			const spec = turn.requests[0].body.tools.find(
				(entry) => entry.function.name === tool.toolName,
			);
			assert(tool.result.validationErrors && spec, "未知のツール失敗");
			assert(
				!z.fromJSONSchema(spec.function.parameters).safeParse(tool.args)
					.success,
			);
			turn.rejectedCalls.push({
				id: tool.toolCallId,
				name: tool.toolName,
				args: tool.args,
			});
		} else {
			assert.equal(tool.result.isError, false);
			const result = JSON.parse(
				tool.result.content.find((part) => part.type === "text").text,
			);
			assert.deepEqual(result, { ok: true, ...tool.args });
		}
		const next = turn.requests
			.flatMap((request) => request.body.messages)
			.filter(
				(message) =>
					message.role === "tool" && message.tool_call_id === tool.toolCallId,
			);
		assert(next.length, "モデルがMCPの結果を受け取っていない");
		for (const message of next)
			assert.deepEqual(JSON.parse(message.content), tool.result);
	}
}
