/**
 * 家族記憶メンテナンス HTTP API の入力検証スキーマ（Zod）とサイズ制限定数を定義する。
 *
 * REST 契約のフィールド名は DB スキーマ・設計文書に合わせて `snake_case` で統一し、
 * 未定義フィールド・不正 ID・サイズ上限超過は境界で HTTP 400 として拒否する。
 */
import { z } from "zod";
import {
	FAMILY_MEMBER_ROLES,
	FTS_SOURCE_TYPES,
	type FtsSourceType,
	MEMORY_IMPORTANCE_MAX,
	MEMORY_IMPORTANCE_MIN,
} from "./types.js";

/** JSON リクエストボディの最大バイト数（32 KiB）。過大入力によるメモリ圧迫を防ぐ。 */
export const MAX_ADMIN_BODY_BYTES = 32_768 as const;
/** 記憶一覧取得の既定件数上限。 */
export const DEFAULT_ADMIN_LIST_LIMIT = 50 as const;
/** 一覧取得の最大件数上限。`MAX_ADMIN_LIST_OFFSET` との和をリポジトリ上限 500 以内に収める。 */
export const MAX_ADMIN_LIST_LIMIT = 100 as const;
/** 一覧取得の最大オフセット。 */
export const MAX_ADMIN_LIST_OFFSET = 400 as const;

const MAX_CONTENT_LENGTH = 2_000 as const;
const MAX_KEYWORDS_LENGTH = 500 as const;
const MAX_CATEGORY_LENGTH = 64 as const;
const MAX_PROFILE_TEXT_LENGTH = 64 as const;
const MAX_QUERY_LENGTH = 200 as const;

const MEMBER_ID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;
const ITEM_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;
const SESSION_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;
const NON_NEGATIVE_INT_PATTERN = /^(?:0|[1-9]\d*)$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function trimmedTextSchema(maxLength: number) {
	return z
		.string()
		.refine((value) => !CONTROL_CHAR_PATTERN.test(value))
		.transform((value) => value.trim())
		.refine((value) => value.length >= 1 && value.length <= maxLength);
}

function optionalKeywordsSchema() {
	return z
		.string()
		.refine((value) => !CONTROL_CHAR_PATTERN.test(value))
		.transform((value) => value.trim())
		.refine((value) => value.length <= MAX_KEYWORDS_LENGTH);
}

const importanceSchema = z
	.number()
	.int()
	.min(MEMORY_IMPORTANCE_MIN)
	.max(MEMORY_IMPORTANCE_MAX);

const isoDatetimeSchema = z.iso.datetime({ offset: true });

/** 記憶レコード ID（パスパラメータ）の検証スキーマ。 */
export const itemIdSchema = z.string().regex(ITEM_ID_PATTERN);

/** 家族メンバーの不変 `user_id` の検証スキーマ。 */
export const memberIdSchema = z.string().regex(MEMBER_ID_PATTERN);

const sessionIdSchema = z.string().regex(SESSION_ID_PATTERN);

const limitQuerySchema = z
	.string()
	.regex(POSITIVE_INT_PATTERN)
	.transform((value) => Number.parseInt(value, 10))
	.refine((value) => value >= 1 && value <= MAX_ADMIN_LIST_LIMIT);

const offsetQuerySchema = z
	.string()
	.regex(NON_NEGATIVE_INT_PATTERN)
	.transform((value) => Number.parseInt(value, 10))
	.refine((value) => value >= 0 && value <= MAX_ADMIN_LIST_OFFSET);

/** `GET /api/sincro/family-memory/items` のクエリ検証スキーマ。 */
export const listItemsQuerySchema = z
	.object({
		kind: z.enum(FTS_SOURCE_TYPES).optional(),
		category: trimmedTextSchema(MAX_CATEGORY_LENGTH).optional(),
		user_id: memberIdSchema.optional(),
		query: z
			.string()
			.refine((value) => !CONTROL_CHAR_PATTERN.test(value))
			.transform((value) => value.trim())
			.refine((value) => value.length <= MAX_QUERY_LENGTH)
			.transform((value) => (value.length > 0 ? value : undefined))
			.optional(),
		limit: limitQuerySchema.optional(),
		offset: offsetQuerySchema.optional(),
	})
	.strict()
	.transform((value) => ({
		...value,
		limit: value.limit ?? DEFAULT_ADMIN_LIST_LIMIT,
		offset: value.offset ?? 0,
	}));

/** `GET /api/sincro/family-memory/items` の解析済みクエリ条件。 */
export type ListItemsQuery = z.infer<typeof listItemsQuerySchema>;

/** `DELETE /api/sincro/family-memory/items/:id` のクエリ検証スキーマ。 */
export const deleteItemQuerySchema = z
	.object({
		kind: z.enum(FTS_SOURCE_TYPES).optional(),
	})
	.strict();

/** `GET /api/sincro/family-memory/members` のクエリ検証スキーマ。 */
export const listMembersQuerySchema = z
	.object({
		limit: limitQuerySchema.optional(),
		offset: offsetQuerySchema.optional(),
	})
	.strict()
	.transform((value) => ({
		limit: value.limit ?? MAX_ADMIN_LIST_LIMIT,
		offset: value.offset ?? 0,
	}));

/** `GET /api/sincro/family-memory/members` の解析済みクエリ条件。 */
export type ListMembersQuery = z.infer<typeof listMembersQuerySchema>;

/** `POST /api/sincro/family-memory/items` の作成リクエスト検証スキーマ。 */
export const createItemBodySchema = z.discriminatedUnion("kind", [
	z
		.object({
			kind: z.literal("shared"),
			category: trimmedTextSchema(MAX_CATEGORY_LENGTH),
			content: trimmedTextSchema(MAX_CONTENT_LENGTH),
			importance: importanceSchema,
			source_session_id: sessionIdSchema.optional(),
		})
		.strict(),
	z
		.object({
			kind: z.literal("member"),
			user_id: memberIdSchema,
			category: trimmedTextSchema(MAX_CATEGORY_LENGTH),
			content: trimmedTextSchema(MAX_CONTENT_LENGTH),
			importance: importanceSchema,
			source_session_id: sessionIdSchema.optional(),
		})
		.strict(),
	z
		.object({
			kind: z.literal("episode"),
			session_id: sessionIdSchema.optional(),
			speaker_user_id: memberIdSchema,
			occurred_at: isoDatetimeSchema.optional(),
			summary: trimmedTextSchema(MAX_CONTENT_LENGTH),
			keywords: optionalKeywordsSchema().optional(),
		})
		.strict(),
	z
		.object({
			kind: z.literal("self_note"),
			content: trimmedTextSchema(MAX_CONTENT_LENGTH),
			importance: importanceSchema,
		})
		.strict(),
]);

/** 記憶作成リクエストの検証済みペイロード。 */
export type CreateItemPayload = z.infer<typeof createItemBodySchema>;

/** `PATCH /api/sincro/family-memory/items/:id` の更新リクエスト検証スキーマ。 */
export const updateItemBodySchema = z
	.object({
		kind: z.enum(FTS_SOURCE_TYPES).optional(),
		category: trimmedTextSchema(MAX_CATEGORY_LENGTH).optional(),
		content: trimmedTextSchema(MAX_CONTENT_LENGTH).optional(),
		importance: importanceSchema.optional(),
		summary: trimmedTextSchema(MAX_CONTENT_LENGTH).optional(),
		keywords: optionalKeywordsSchema().optional(),
		occurred_at: isoDatetimeSchema.optional(),
	})
	.strict()
	.refine(
		(value) =>
			value.category !== undefined ||
			value.content !== undefined ||
			value.importance !== undefined ||
			value.summary !== undefined ||
			value.keywords !== undefined ||
			value.occurred_at !== undefined,
		{ message: "At least one updatable field is required" },
	);

/** 記憶更新リクエストの検証済みペイロード。 */
export type UpdateItemPayload = z.infer<typeof updateItemBodySchema>;

/** `PUT /api/sincro/family-memory/members/:userId` のメンバー登録・更新スキーマ。 */
export const upsertMemberBodySchema = z
	.object({
		display_name: trimmedTextSchema(MAX_PROFILE_TEXT_LENGTH),
		nickname: trimmedTextSchema(MAX_PROFILE_TEXT_LENGTH).optional(),
		relationship: trimmedTextSchema(MAX_PROFILE_TEXT_LENGTH).optional(),
		role: z.enum(FAMILY_MEMBER_ROLES).optional(),
	})
	.strict();

/** メンバー登録・更新リクエストの検証済みペイロード。 */
export type UpsertMemberPayload = z.infer<typeof upsertMemberBodySchema>;

/**
 * 確定したレコード種別に対して更新フィールドの整合性を検証する。
 * 種別に存在しないフィールドが含まれる場合は `false` を返す。
 */
export function isPatchCompatibleWithKind(
	kind: FtsSourceType,
	patch: UpdateItemPayload,
): boolean {
	if (kind === "shared" || kind === "member") {
		return (
			patch.summary === undefined &&
			patch.keywords === undefined &&
			patch.occurred_at === undefined
		);
	}
	if (kind === "episode") {
		return (
			patch.category === undefined &&
			patch.content === undefined &&
			patch.importance === undefined
		);
	}
	return (
		patch.category === undefined &&
		patch.summary === undefined &&
		patch.keywords === undefined &&
		patch.occurred_at === undefined
	);
}

/** 明示統合は設定を変更しない空のJSONオブジェクトだけを受理する。 */
export const consolidateBodySchema = z.object({}).strict();
