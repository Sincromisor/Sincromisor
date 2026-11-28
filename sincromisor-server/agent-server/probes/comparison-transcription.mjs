/** 原稿を受け取らず、固定した条件で実音声だけを転写して生応答を保存する。 */
import assert from "node:assert/strict";

export async function transcribe(runtime, parts) {
	const config = runtime.config;
	const record = { start: performance.now(), wall: Date.now() };
	const body = {
		model: config.audioModel,
		temperature: 0,
		seed: 123,
		max_tokens: 1024,
		cache_prompt: false,
		stream: false,
		chat_template_kwargs: { enable_thinking: false },
		messages: [
			{
				role: "user",
				content: [
					{
						type: "text",
						text: "聞こえた日本語をそのまま文字に起こしてください",
					},
					...parts.map((part) => ({
						type: "input_audio",
						input_audio: { format: "wav", data: part.data },
					})),
				],
			},
		],
	};
	record.body = body;
	try {
		const response = await runtime.nativeFetch(
			`${config.audioOrigin}/v1/chat/completions`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(300000),
			},
		);
		record.status = response.status;
		record.response = await response.json();
		assert(response.ok, JSON.stringify(record.response));
		record.text = record.response.choices[0].message.content;
		assert(record.text?.trim(), "空の転写");
		assert.equal(
			record.response.choices[0].finish_reason,
			"stop",
			"転写が途中終了",
		);
	} catch (error) {
		record.error = String(error);
	}
	record.end = performance.now();
	return record;
}
