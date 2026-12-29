/**
 * 管理者向け家族記憶メンテナンス HTTP API（`/api/sincro/family-memory/...`）の入口を提供する。
 *
 * 全リクエストの先頭で管理者認可（`deps.authorize`）を実行し、結果を構造化監査ログ
 * `family_memory_admin` へ記録する。標準 Fetch の `Request` / `Response` を直接扱うため、
 * `application.ts` の Mastra ミドルウェアと単体テストの双方から同一経路を検証できる。
 */
import type { ContextWithMastra, Middleware } from "@mastra/core/server";
import {
	AdminHttpError,
	emitFamilyMemoryAdminAudit,
	extractSafeTargetId,
	FAMILY_MEMORY_ADMIN_BASE_PATH,
	type FamilyMemoryAdminLogger,
	inferAdminAuditHints,
	parseAdminRoute,
} from "./adminAudit.js";
import type { FamilyMemoryAdminAuthorizer } from "./adminAuth.js";
import { dispatchAdminEndpoint } from "./adminEndpointHandlers.js";
import type { FamilyMemoryConsolidationWorker } from "./consolidationWorker.js";
import type { FamilyMemoryRepository } from "./repository.js";

/** 管理者向け記憶メンテナンスルートが依存する外部境界。 */
export type FamilyMemoryAdminDeps = {
	repository: FamilyMemoryRepository;
	consolidation?: Pick<FamilyMemoryConsolidationWorker, "triggerNow">;
	authorize: FamilyMemoryAdminAuthorizer;
	logger?: FamilyMemoryAdminLogger;
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json; charset=utf-8" },
	});
}

/** Cookie 認証の更新操作はブラウザーからの同一オリジン要求に限定する。 */
function validateMutationRequest(request: Request, cookieAuth: boolean): void {
	const hasBody = ["POST", "PATCH", "PUT"].includes(request.method);
	if (cookieAuth && (hasBody || request.method === "DELETE")) {
		const origin = request.headers.get("origin");
		const fetchSite = request.headers.get("sec-fetch-site");
		if (
			(origin !== null && origin !== new URL(request.url).origin) ||
			(fetchSite !== null && fetchSite !== "same-origin") ||
			(origin === null && fetchSite !== "same-origin")
		) {
			throw new AdminHttpError(403, "csrf_rejected", "Forbidden");
		}
	}
	if (
		hasBody &&
		request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
			"application/json"
	) {
		throw new AdminHttpError(
			415,
			"unsupported_media_type",
			"Unsupported Media Type",
		);
	}
}

/**
 * `/api/sincro/family-memory/...` の管理者向け HTTP リクエストを処理する。
 * 未認証は HTTP 401、権限不足は HTTP 403、入力検証違反は HTTP 400、対象不在は HTTP 404 を返す。
 */
export async function handleFamilyMemoryAdminRequest(
	request: Request,
	deps: FamilyMemoryAdminDeps,
): Promise<Response> {
	const startedAt = performance.now();
	const url = new URL(request.url);
	const route = parseAdminRoute(url.pathname);
	const hints = inferAdminAuditHints(route, request.method);

	const authResult = await deps.authorize(request);
	if (!authResult.authorized) {
		emitFamilyMemoryAdminAudit(deps.logger, {
			actorUserId: authResult.actorUserId,
			action: hints.action,
			targetKind: hints.targetKind,
			outcome: "rejected",
			statusCode: authResult.status,
			reason: authResult.reason,
			durationMs: performance.now() - startedAt,
		});
		return jsonResponse(
			{ error: authResult.status === 403 ? "Forbidden" : "Unauthorized" },
			authResult.status,
		);
	}

	try {
		validateMutationRequest(
			request,
			authResult.principal.authenticatedByCookie ?? false,
		);
		const outcome = await dispatchAdminEndpoint(
			{
				request,
				url,
				repository: deps.repository,
				consolidation: deps.consolidation,
			},
			route,
		);
		emitFamilyMemoryAdminAudit(deps.logger, {
			actorUserId: authResult.principal.id,
			action: outcome.action,
			targetKind: outcome.targetKind,
			targetId: outcome.targetId,
			outcome:
				outcome.status >= 500
					? "failed"
					: outcome.status < 400
						? "success"
						: "rejected",
			statusCode: outcome.status,
			reason: outcome.reason,
			durationMs: performance.now() - startedAt,
		});
		return jsonResponse(outcome.body, outcome.status);
	} catch (error) {
		const safeId = extractSafeTargetId(route);
		if (error instanceof AdminHttpError) {
			emitFamilyMemoryAdminAudit(deps.logger, {
				actorUserId: authResult.principal.id,
				action: hints.action,
				targetKind: error.targetKind ?? hints.targetKind,
				targetId: safeId,
				outcome: "rejected",
				statusCode: error.status,
				reason: error.reason,
				durationMs: performance.now() - startedAt,
			});
			return jsonResponse({ error: error.message }, error.status);
		}
		emitFamilyMemoryAdminAudit(deps.logger, {
			actorUserId: authResult.principal.id,
			action: hints.action,
			targetKind: hints.targetKind,
			targetId: safeId,
			outcome: "failed",
			statusCode: 500,
			reason: "internal_error",
			durationMs: performance.now() - startedAt,
			error,
		});
		return jsonResponse({ error: "Internal Server Error" }, 500);
	}
}

/** Mastra の `server.middleware` へ登録する管理者向け家族記憶メンテナンスルートを生成する。 */
export function createFamilyMemoryAdminMiddleware(
	deps: FamilyMemoryAdminDeps,
): Middleware {
	return {
		path: `${FAMILY_MEMORY_ADMIN_BASE_PATH}/*`,
		handler: (c: ContextWithMastra) =>
			handleFamilyMemoryAdminRequest(c.req.raw, deps),
	};
}
