/** 分割位置によらずSSEを読み、本文の最初の到着と途中失敗を原本に残す。 */
export async function readEvents(response, record) {
	record.status = response.status;
	record.events = [];
	const decoder = new TextDecoder();
	let pending = "";
	function consume(line) {
		if (!line.startsWith("data:")) return;
		const data = line.slice(5).trim();
		if (data === "[DONE]") {
			record.done = true;
			return;
		}
		if (!data) return;
		const event = JSON.parse(data);
		const at = performance.now();
		record.events.push({ at, event });
		const text =
			event.choices?.[0]?.delta?.content ??
			(event.type === "text-delta" ? event.payload.text : "");
		if (text?.trim() && record.firstBody === undefined) record.firstBody = at;
	}
	try {
		if (!response.ok) throw Error(await response.text());
		for await (const chunk of response.body) {
			pending += decoder.decode(chunk, { stream: true });
			const lines = pending.split("\n");
			pending = lines.pop();
			for (const line of lines) consume(line);
		}
		pending += decoder.decode();
		if (pending) consume(pending);
	} catch (error) {
		record.error = String(error);
		throw error;
	} finally {
		record.end = performance.now();
	}
	return record;
}
