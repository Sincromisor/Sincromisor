/**
 * 家族記憶メンテナンス HTTP API の各エンドポイント別入力解析・処理ハンドラを提供する。
 *
 * 認証および監査ログの送出は上位の `adminRoutes.ts` が一括担当し、
 * 本モジュールはクエリ・パス・上限付き JSON ボディの Zod 検証と業務操作の呼び出しに専念する。
 */
import {
	AdminHttpError,
	decodeAdminPathParam,
	type ParsedAdminRoute,
} from "./adminAudit.js";
import {
	createAdminItem,
	deleteAdminItem,
	updateAdminItem,
} from "./adminItemMutations.js";
import { listAdminItems } from "./adminItemQueries.js";
import {
	deleteAdminMember,
	listAdminMembers,
	upsertAdminMember,
} from "./adminMemberOperations.js";
import {
	consolidateBodySchema,
	createItemBodySchema,
	deleteItemQuerySchema,
	itemIdSchema,
	listItemsQuerySchema,
	listMembersQuerySchema,
	MAX_ADMIN_BODY_BYTES,
	memberIdSchema,
	updateItemBodySchema,
	upsertMemberBodySchema,
} from "./adminSchemas.js";
import type { FamilyMemoryConsolidationWorker } from "./consolidationWorker.js";
import type { FamilyMemoryRepository } from "./repository.js";

/** 各エンドポイントハンドラへ渡すリクエスト文脈。 */
export type AdminEndpointContext = {
	request: Request;
	url: URL;
	repository: FamilyMemoryRepository;
	consolidation?: Pick<FamilyMemoryConsolidationWorker, "triggerNow">;
};

/** エンドポイント処理結果。HTTP 応答と監査ログ用メタデータを対にして返す。 */
export type AdminEndpointOutcome = {
	status: number;
	body: Record<string, unknown>;
	action: string;
	targetKind: string;
	targetId?: string;
	reason?: string;
};

function parseUniqueQuery(url: URL): Record<string, string> | undefined {
	const result: Record<string, string> = {};
	for (const [key, value] of url.searchParams.entries()) {
		// 同一キーの重複指定は意図しない絞り込みを防ぐため拒否する。
		if (key in result) return undefined;
		result[key] = value;
	}
	return result;
}

async function readBoundedJson(request: Request): Promise<unknown> {
	const rawLength = request.headers.get("content-length");
	if (rawLength !== null) {
		const declared = Number.parseInt(rawLength, 10);
		if (Number.isFinite(declared) && declared > MAX_ADMIN_BODY_BYTES) {
			throw new AdminHttpError(
				400,
				"payload_too_large",
				"Request body exceeds maximum allowed size",
			);
		}
	}
	const text = await request.text();
	if (Buffer.byteLength(text, "utf8") > MAX_ADMIN_BODY_BYTES) {
		throw new AdminHttpError(
			400,
			"payload_too_large",
			"Request body exceeds maximum allowed size",
		);
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new AdminHttpError(400, "invalid_json", "Invalid JSON body");
	}
}

function methodNotAllowed(targetKind: string): AdminEndpointOutcome {
	return {
		status: 405,
		body: { error: "Method Not Allowed" },
		action: "unknown",
		targetKind,
		reason: "method_not_allowed",
	};
}

async function handleItemsCollection(
	ctx: AdminEndpointContext,
): Promise<AdminEndpointOutcome> {
	if (ctx.request.method === "GET") {
		const rawQuery = parseUniqueQuery(ctx.url);
		const parsed = rawQuery
			? listItemsQuerySchema.safeParse(rawQuery)
			: { success: false as const };
		if (!parsed.success) {
			throw new AdminHttpError(
				400,
				"invalid_query",
				"Invalid query parameters",
			);
		}
		return {
			status: 200,
			body: await listAdminItems(ctx.repository, parsed.data),
			action: "list_items",
			targetKind: parsed.data.kind ?? "all",
		};
	}
	if (ctx.request.method === "POST") {
		const parsed = createItemBodySchema.safeParse(
			await readBoundedJson(ctx.request),
		);
		if (!parsed.success) {
			throw new AdminHttpError(
				400,
				"validation_error",
				"Invalid memory item payload",
			);
		}
		const item = await createAdminItem(ctx.repository, parsed.data);
		return {
			status: 201,
			body: { item },
			action: "create_item",
			targetKind: item.kind,
			targetId: item.id,
		};
	}
	return methodNotAllowed("all");
}

async function handleItemDetail(
	ctx: AdminEndpointContext,
	rawId: string,
): Promise<AdminEndpointOutcome> {
	if (ctx.request.method !== "PATCH" && ctx.request.method !== "DELETE") {
		return methodNotAllowed("unknown");
	}
	const parsedId = itemIdSchema.safeParse(decodeAdminPathParam(rawId));
	if (!parsedId.success) {
		throw new AdminHttpError(400, "invalid_id", "Invalid memory item id");
	}
	const id = parsedId.data;
	if (ctx.request.method === "PATCH") {
		const parsedBody = updateItemBodySchema.safeParse(
			await readBoundedJson(ctx.request),
		);
		if (!parsedBody.success) {
			throw new AdminHttpError(
				400,
				"validation_error",
				"Invalid memory update payload",
			);
		}
		const item = await updateAdminItem(ctx.repository, id, parsedBody.data);
		return {
			status: 200,
			body: { item },
			action: "update_item",
			targetKind: item.kind,
			targetId: item.id,
		};
	}
	const rawQuery = parseUniqueQuery(ctx.url);
	const parsedQuery = rawQuery
		? deleteItemQuerySchema.safeParse(rawQuery)
		: { success: false as const };
	if (!parsedQuery.success) {
		throw new AdminHttpError(400, "invalid_query", "Invalid query parameters");
	}
	const deleted = await deleteAdminItem(
		ctx.repository,
		id,
		parsedQuery.data.kind,
	);
	return {
		status: 200,
		body: { deleted: true, id: deleted.id, kind: deleted.kind },
		action: "delete_item",
		targetKind: deleted.kind,
		targetId: deleted.id,
	};
}

async function handleMembersCollection(
	ctx: AdminEndpointContext,
): Promise<AdminEndpointOutcome> {
	if (ctx.request.method !== "GET") return methodNotAllowed("member_profile");
	const rawQuery = parseUniqueQuery(ctx.url);
	const parsed = rawQuery
		? listMembersQuerySchema.safeParse(rawQuery)
		: { success: false as const };
	if (!parsed.success) {
		throw new AdminHttpError(
			400,
			"invalid_query",
			"Invalid query parameters",
			"member_profile",
		);
	}
	return {
		status: 200,
		body: await listAdminMembers(ctx.repository, parsed.data),
		action: "list_members",
		targetKind: "member_profile",
	};
}

async function handleMemberDetail(
	ctx: AdminEndpointContext,
	rawUserId: string,
): Promise<AdminEndpointOutcome> {
	if (ctx.request.method !== "PUT" && ctx.request.method !== "DELETE") {
		return methodNotAllowed("member_profile");
	}
	const parsedId = memberIdSchema.safeParse(decodeAdminPathParam(rawUserId));
	if (!parsedId.success) {
		throw new AdminHttpError(
			400,
			"invalid_user_id",
			"Invalid member user_id",
			"member_profile",
		);
	}
	const userId = parsedId.data;
	if (ctx.request.method === "PUT") {
		const parsedBody = upsertMemberBodySchema.safeParse(
			await readBoundedJson(ctx.request),
		);
		if (!parsedBody.success) {
			throw new AdminHttpError(
				400,
				"validation_error",
				"Invalid member payload",
				"member_profile",
			);
		}
		const { member, created } = await upsertAdminMember(
			ctx.repository,
			userId,
			parsedBody.data,
		);
		return {
			status: created ? 201 : 200,
			body: { member },
			action: "upsert_member",
			targetKind: "member_profile",
			targetId: member.user_id,
		};
	}
	if ([...ctx.url.searchParams.keys()].length > 0) {
		throw new AdminHttpError(
			400,
			"invalid_query",
			"Invalid query parameters",
			"member_profile",
		);
	}
	const deleted = await deleteAdminMember(ctx.repository, userId);
	return {
		status: 200,
		body: { deleted: true, user_id: deleted.user_id },
		action: "delete_member",
		targetKind: "member_profile",
		targetId: deleted.user_id,
	};
}

/** 明示統合は既存の単一ワーカーを利用し、結果の件数と安全な分類だけを返す。 */
async function handleConsolidate(
	ctx: AdminEndpointContext,
): Promise<AdminEndpointOutcome> {
	if (ctx.request.method !== "POST") return methodNotAllowed("all");
	if (ctx.url.searchParams.size > 0)
		throw new AdminHttpError(400, "invalid_query", "Invalid query parameters");
	if (ctx.request.body !== null) {
		const body = consolidateBodySchema.safeParse(
			await readBoundedJson(ctx.request),
		);
		if (!body.success) {
			throw new AdminHttpError(
				400,
				"validation_error",
				"Invalid consolidation payload",
			);
		}
	}
	if (!ctx.consolidation) {
		return {
			status: 503,
			body: { error: "Consolidation unavailable" },
			action: "consolidate",
			targetKind: "all",
			reason: "unavailable",
		};
	}
	const result = await ctx.consolidation.triggerNow();
	return {
		status:
			result.outcome === "failed" || result.outcome === "cancelled" ? 503 : 200,
		body: {
			outcome: result.outcome,
			processed_count: result.processedCount,
			added_count: result.added,
			updated_count: result.updated,
			deleted_count: result.deleted,
			...(result.reason ? { reason: result.reason } : {}),
		},
		action: "consolidate",
		targetKind: "all",
		reason: result.reason,
	};
}

/** 解析済みルートに対応する管理者エンドポイント処理へ振り分ける。 */
export async function dispatchAdminEndpoint(
	ctx: AdminEndpointContext,
	route: ParsedAdminRoute,
): Promise<AdminEndpointOutcome> {
	if (route.kind === "consolidate") return handleConsolidate(ctx);
	if (route.kind === "items_collection") return handleItemsCollection(ctx);
	if (route.kind === "item_detail") return handleItemDetail(ctx, route.rawId);
	if (route.kind === "members_collection") return handleMembersCollection(ctx);
	if (route.kind === "member_detail") {
		return handleMemberDetail(ctx, route.rawUserId);
	}
	return {
		status: 404,
		body: { error: "Not Found" },
		action: "unknown",
		targetKind: "unknown",
		reason: "route_not_found",
	};
}
