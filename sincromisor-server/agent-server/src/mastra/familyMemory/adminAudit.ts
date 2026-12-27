/**
 * 家族記憶メンテナンス HTTP API のルート解析と監査ログ（`family_memory_admin`）出力を提供する。
 *
 * 監査ログには実行主体 ID・操作種別・対象カテゴリ・検証済み対象 ID・成否を記録し、
 * 記憶本文・メンバー本文・検索語・未検証パス断片・認証トークンは一切含めない。
 */
import type { PinoLogger } from "@mastra/loggers";
import { failureFields } from "../failureDiagnostics.js";
import { itemIdSchema, memberIdSchema } from "./adminSchemas.js";

/** 管理 API のベースパス接頭辞。 */
export const FAMILY_MEMORY_ADMIN_BASE_PATH =
	"/api/sincro/family-memory" as const;

/** 監査ログ出力に使う最小ロガー境界。 */
export type FamilyMemoryAdminLogger = Pick<
	PinoLogger,
	"info" | "warn" | "error"
>;

/** 管理者操作の業務エラー。HTTP 応答ステータスと安全な英語メッセージだけを保持する。 */
export class AdminHttpError extends Error {
	readonly status: 400 | 403 | 404 | 415;
	readonly reason: string;
	readonly targetKind?: string;

	constructor(
		status: 400 | 403 | 404 | 415,
		reason: string,
		message: string,
		targetKind?: string,
	) {
		super(message);
		this.name = "AdminHttpError";
		this.status = status;
		this.reason = reason;
		this.targetKind = targetKind;
	}
}

/** `/api/sincro/family-memory/...` 配下の解析済みルート種別。 */
export type ParsedAdminRoute =
	| { kind: "items_collection" }
	| { kind: "item_detail"; rawId: string }
	| { kind: "members_collection" }
	| { kind: "member_detail"; rawUserId: string }
	| { kind: "consolidate" }
	| { kind: "not_found" };

/** 構造化監査ログ `family_memory_admin` へ記録するメタデータ。 */
export type FamilyMemoryAdminAuditRecord = {
	action: string;
	targetKind: string;
	targetId?: string;
	actorUserId?: string;
	outcome: "success" | "rejected" | "failed";
	statusCode: number;
	reason?: string;
	durationMs: number;
	error?: unknown;
};

/** パスセグメントの URL デコードを行う。空文字や不正エスケープは `undefined` を返す。 */
export function decodeAdminPathParam(raw: string): string | undefined {
	if (raw.length === 0) return undefined;
	try {
		return decodeURIComponent(raw);
	} catch {
		return undefined;
	}
}

/** リクエストパスを家族記憶メンテナンス API の対象ルートへ分類する。 */
export function parseAdminRoute(pathname: string): ParsedAdminRoute {
	const prefix = `${FAMILY_MEMORY_ADMIN_BASE_PATH}/`;
	if (!pathname.startsWith(prefix)) return { kind: "not_found" };
	const segments = pathname.slice(prefix.length).split("/");
	if (segments.length === 1 && segments[0] === "consolidate")
		return { kind: "consolidate" };
	if (segments.length === 1 && segments[0] === "items") {
		return { kind: "items_collection" };
	}
	if (segments.length === 2 && segments[0] === "items") {
		return { kind: "item_detail", rawId: segments[1] };
	}
	if (segments.length === 1 && segments[0] === "members") {
		return { kind: "members_collection" };
	}
	if (segments.length === 2 && segments[0] === "members") {
		return { kind: "member_detail", rawUserId: segments[1] };
	}
	return { kind: "not_found" };
}

/** ルート種別と HTTP メソッドから、監査ログ既定の操作種別・対象カテゴリを推定する。 */
export function inferAdminAuditHints(
	route: ParsedAdminRoute,
	method: string,
): { action: string; targetKind: string } {
	if (route.kind === "consolidate")
		return { action: "consolidate", targetKind: "all" };
	if (route.kind === "items_collection") {
		if (method === "GET") return { action: "list_items", targetKind: "all" };
		if (method === "POST")
			return { action: "create_item", targetKind: "unknown" };
		return { action: "unknown", targetKind: "all" };
	}
	if (route.kind === "item_detail") {
		if (method === "PATCH")
			return { action: "update_item", targetKind: "unknown" };
		if (method === "DELETE")
			return { action: "delete_item", targetKind: "unknown" };
		return { action: "unknown", targetKind: "unknown" };
	}
	if (route.kind === "members_collection") {
		return {
			action: method === "GET" ? "list_members" : "unknown",
			targetKind: "member_profile",
		};
	}
	if (route.kind === "member_detail") {
		if (method === "PUT") {
			return { action: "upsert_member", targetKind: "member_profile" };
		}
		if (method === "DELETE") {
			return { action: "delete_member", targetKind: "member_profile" };
		}
		return { action: "unknown", targetKind: "member_profile" };
	}
	return { action: "unknown", targetKind: "unknown" };
}

/**
 * 失敗時監査ログに安全に載せられる検証済み ID のみを抽出する。
 * 形式不正なパス断片に本文や秘密が紛れ込んでもログへ出力しない。
 */
export function extractSafeTargetId(
	route: ParsedAdminRoute,
): string | undefined {
	if (route.kind === "item_detail") {
		const parsed = itemIdSchema.safeParse(decodeAdminPathParam(route.rawId));
		return parsed.success ? parsed.data : undefined;
	}
	if (route.kind === "member_detail") {
		const parsed = memberIdSchema.safeParse(
			decodeAdminPathParam(route.rawUserId),
		);
		return parsed.success ? parsed.data : undefined;
	}
	return undefined;
}

/** 管理者操作の結果を構造化監査ログ `family_memory_admin` へ記録する。 */
export function emitFamilyMemoryAdminAudit(
	logger: FamilyMemoryAdminLogger | undefined,
	record: FamilyMemoryAdminAuditRecord,
): void {
	if (!logger) return;
	const fields: Record<string, string | number | boolean> = {
		event: "family_memory_admin",
		action: record.action,
		...(record.actorUserId !== undefined
			? { actor_user_id: record.actorUserId }
			: {}),
		target_kind: record.targetKind,
		...(record.targetId !== undefined ? { target_id: record.targetId } : {}),
		outcome: record.outcome,
		status_code: record.statusCode,
		...(record.reason !== undefined ? { reason: record.reason } : {}),
		duration_ms: record.durationMs,
	};
	if (record.outcome === "failed") {
		logger.error("Family memory admin operation failed", {
			...fields,
			...(record.error !== undefined ? failureFields(record.error) : {}),
		});
		return;
	}
	if (record.outcome === "rejected") {
		logger.warn("Family memory admin operation", fields);
		return;
	}
	logger.info("Family memory admin operation", fields);
}
