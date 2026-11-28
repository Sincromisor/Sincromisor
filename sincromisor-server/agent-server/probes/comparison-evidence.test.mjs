/** 拒否された引数を欠測にせず、架空の実行やモデルへの結果欠落を見逃さない。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEvidence } from "./comparison-evidence.mjs";

function rejectedTurn() {
	// reason: モデルの要求・拒否結果・保存履歴を一組の固定例として照合する。
	const args = { room: "別室" };
	const result = { error: true, validationErrors: { room: "定義にない部屋" } };
	const call = {
		id: "call-1",
		name: "reserve_room",
		arguments: JSON.stringify(args),
	};
	const invocation = {
		state: "result",
		toolCallId: call.id,
		toolName: call.name,
		args,
		result,
	};
	const tools = [
		{
			type: "function",
			function: {
				name: call.name,
				parameters: {
					type: "object",
					properties: { room: { type: "string", const: "試験室" } },
					required: ["room"],
					additionalProperties: false,
				},
			},
		},
	];
	const timings = { cache_n: 0, prompt_n: 10, predicted_n: 10 };
	return {
		before: [],
		calls: [],
		text: "その部屋は予約できません。",
		after: [
			{
				id: "user-1",
				role: "user",
				content: { format: 2, parts: [{ type: "text", text: "予約して" }] },
			},
			{
				id: "assistant-1",
				role: "assistant",
				content: {
					format: 2,
					parts: [
						{ type: "tool-invocation", toolInvocation: invocation },
						{ type: "text", text: "その部屋は予約できません。" },
					],
				},
			},
		],
		requests: [
			{
				body: { tools, messages: [{ role: "user", content: "予約して" }] },
				events: [
					{
						event: {
							timings,
							choices: [
								{
									finish_reason: "tool_calls",
									delta: {
										tool_calls: [
											{
												index: 0,
												id: call.id,
												function: {
													name: call.name,
													arguments: call.arguments,
												},
											},
										],
									},
								},
							],
						},
					},
				],
			},
			{
				body: {
					tools,
					messages: [
						{
							role: "tool",
							tool_call_id: call.id,
							content: JSON.stringify(result),
						},
					],
				},
				events: [
					{
						event: {
							timings,
							choices: [
								{
									finish_reason: "stop",
									delta: { content: "その部屋は予約できません。" },
								},
							],
						},
					},
				],
			},
		],
	};
}

test("無効な引数の拒否と会話継続を記録できる", () => {
	const turn = rejectedTurn();
	checkEvidence(turn);
	assert.equal(turn.rejectedCalls.length, 1);
	assert.equal(turn.rejectedCalls[0].args.room, "別室");
});

test("拒否された要求を実行済みとして扱わない", () => {
	const turn = rejectedTurn();
	turn.calls.push({ args: { room: "別室" } });
	assert.throws(() => checkEvidence(turn));
});

test("拒否結果が次のモデル要求に届かなければ不成立", () => {
	const turn = rejectedTurn();
	turn.requests[1].body.messages = [];
	assert.throws(() => checkEvidence(turn), /結果を受け取っていない/);
});
