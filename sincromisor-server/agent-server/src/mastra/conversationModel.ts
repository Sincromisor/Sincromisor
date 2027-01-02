/** 会話用の互換 API が返す自由文や要求情報を Mastra のログ・応答へ渡さない。 */
import { ModelRouterLanguageModel } from "@mastra/core/llm";
import { failureFields } from "./failureDiagnostics.js";

type Options = Parameters<ModelRouterLanguageModel["doStream"]>[0];
type Result = Awaited<ReturnType<ModelRouterLanguageModel["doStream"]>>;

/** 元の例外や cause には接続先や本文があるため、再分類に必要な既知属性だけを移す。 */
function safeError(error: unknown): Error {
	const fields = failureFields(error);
	return Object.assign(new Error(String(fields.reason)), {
		name: fields.exception_type,
		statusCode: fields.http_status,
		code: fields.error_code,
	});
}

/** HTTP 開始前の例外と、受信途中に届くエラーの両方を同じ境界で処理する。 */
async function protectResponse(request: Promise<Result>): Promise<Result> {
	try {
		const result = await request;
		const reader = result.stream.getReader();
		return {
			...result,
			stream: new ReadableStream({
				async pull(controller) {
					try {
						const { done, value } = await reader.read();
						if (done) return controller.close();
						controller.enqueue(
							value.type === "error"
								? { type: "error", error: safeError(value.error) }
								: value,
						);
					} catch (error) {
						controller.error(safeError(error));
					}
				},
				cancel: (reason) => reader.cancel(reason),
			}),
		};
	} catch (error) {
		throw safeError(error);
	}
}

/** Studio の一括生成にも会話ストリームと同じ秘密保護を適用する。 */
export class ConversationModel extends ModelRouterLanguageModel {
	override doStream(options: Options) {
		return protectResponse(super.doStream(options));
	}

	override doGenerate(options: Options) {
		return protectResponse(super.doGenerate(options));
	}
}
