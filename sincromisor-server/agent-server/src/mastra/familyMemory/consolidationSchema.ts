/**
 * 記憶統合用 LLM が出力する JSON パッチのスキーマ検証と安全な解析を提供する。
 *
 * 小型ローカルモデル（例: gemma-4-E2B-it）でも安定して生成できるよう、
 * 操作を `add` / `update` / `delete` の単純なフラット配列へ制限しつつ、
 * 未知キー・制御文字・不正 ID・権限ロール変更を境界で厳格に拒否する。
 */
import { z } from "zod";
import { itemIdSchema, memberIdSchema } from "./adminSchemas.js";
import {
	FAMILY_MEMORY_CATEGORIES,
	FTS_SOURCE_TYPES,
	MEMORY_IMPORTANCE_MAX,
	MEMORY_IMPORTANCE_MIN,
} from "./types.js";

/** 1回の記憶統合パッチで受理する最大操作件数。暴走出力による大量書き換えを防ぐ。 */
export const MAX_PATCH_OPERATIONS = 32 as const;
const MAX_CONSOLIDATION_CONTENT_LENGTH = 500 as const;
const MAX_CONSOLIDATION_KEYWORDS_LENGTH = 200 as const;
const MAX_CONSOLIDATION_PROFILE_LENGTH = 64 as const;
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const MARKDOWN_JSON_FENCE_PATTERN =
	/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i;

/** LLM 出力の JSON 構文不正またはスキーマ違反を表す解析エラー。原因分類のみを保持し本文を含めない。 */
export class ConsolidationParseError extends Error {
	readonly reason: "invalid_json" | "schema_violation";

	constructor(reason: "invalid_json" | "schema_violation", message: string) {
		super(message);
		this.name = "ConsolidationParseError";
		this.reason = reason;
	}
}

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
		.refine((value) => value.length <= MAX_CONSOLIDATION_KEYWORDS_LENGTH);
}

const categorySchema = z.enum(FAMILY_MEMORY_CATEGORIES);

const importanceSchema = z
	.number()
	.int()
	.min(MEMORY_IMPORTANCE_MIN)
	.max(MEMORY_IMPORTANCE_MAX);

const isoDatetimeSchema = z.iso.datetime({ offset: true });

const addSharedSchema = z
	.object({
		op: z.literal("add"),
		kind: z.literal("shared"),
		category: categorySchema,
		content: trimmedTextSchema(MAX_CONSOLIDATION_CONTENT_LENGTH),
		importance: importanceSchema,
	})
	.strict();

const addMemberSchema = z
	.object({
		op: z.literal("add"),
		kind: z.literal("member"),
		user_id: memberIdSchema,
		category: categorySchema,
		content: trimmedTextSchema(MAX_CONSOLIDATION_CONTENT_LENGTH),
		importance: importanceSchema,
	})
	.strict();

const addEpisodeSchema = z
	.object({
		op: z.literal("add"),
		kind: z.literal("episode"),
		speaker_user_id: memberIdSchema,
		summary: trimmedTextSchema(MAX_CONSOLIDATION_CONTENT_LENGTH),
		keywords: optionalKeywordsSchema().optional(),
		occurred_at: isoDatetimeSchema.optional(),
	})
	.strict();

const addSelfNoteSchema = z
	.object({
		op: z.literal("add"),
		kind: z.literal("self_note"),
		content: trimmedTextSchema(MAX_CONSOLIDATION_CONTENT_LENGTH),
		importance: importanceSchema,
	})
	.strict();

const updateSharedSchema = z
	.object({
		op: z.literal("update"),
		kind: z.literal("shared"),
		id: itemIdSchema,
		category: categorySchema.optional(),
		content: trimmedTextSchema(MAX_CONSOLIDATION_CONTENT_LENGTH).optional(),
		importance: importanceSchema.optional(),
	})
	.strict()
	.refine(
		(v) =>
			v.category !== undefined ||
			v.content !== undefined ||
			v.importance !== undefined,
	);

const updateMemberSchema = z
	.object({
		op: z.literal("update"),
		kind: z.literal("member"),
		id: itemIdSchema,
		category: categorySchema.optional(),
		content: trimmedTextSchema(MAX_CONSOLIDATION_CONTENT_LENGTH).optional(),
		importance: importanceSchema.optional(),
	})
	.strict()
	.refine(
		(v) =>
			v.category !== undefined ||
			v.content !== undefined ||
			v.importance !== undefined,
	);

const updateEpisodeSchema = z
	.object({
		op: z.literal("update"),
		kind: z.literal("episode"),
		id: itemIdSchema,
		summary: trimmedTextSchema(MAX_CONSOLIDATION_CONTENT_LENGTH).optional(),
		keywords: optionalKeywordsSchema().optional(),
		occurred_at: isoDatetimeSchema.optional(),
	})
	.strict()
	.refine(
		(v) =>
			v.summary !== undefined ||
			v.keywords !== undefined ||
			v.occurred_at !== undefined,
	);

const updateSelfNoteSchema = z
	.object({
		op: z.literal("update"),
		kind: z.literal("self_note"),
		id: itemIdSchema,
		content: trimmedTextSchema(MAX_CONSOLIDATION_CONTENT_LENGTH).optional(),
		importance: importanceSchema.optional(),
	})
	.strict()
	.refine((v) => v.content !== undefined || v.importance !== undefined);

// 権限ロールは認可境界の資産であるため、自律統合パッチでの変更対象から除外する。
const updateMemberProfileSchema = z
	.object({
		op: z.literal("update"),
		kind: z.literal("member_profile"),
		user_id: memberIdSchema,
		display_name: trimmedTextSchema(
			MAX_CONSOLIDATION_PROFILE_LENGTH,
		).optional(),
		nickname: trimmedTextSchema(MAX_CONSOLIDATION_PROFILE_LENGTH).optional(),
		relationship: trimmedTextSchema(
			MAX_CONSOLIDATION_PROFILE_LENGTH,
		).optional(),
	})
	.strict()
	.refine(
		(v) =>
			v.display_name !== undefined ||
			v.nickname !== undefined ||
			v.relationship !== undefined,
	);

const deleteMemorySchema = z
	.object({
		op: z.literal("delete"),
		kind: z.enum(FTS_SOURCE_TYPES),
		id: itemIdSchema,
	})
	.strict();

/** 単一の記憶更新操作スキーマ。 */
export const consolidationOperationSchema = z.union([
	addSharedSchema,
	addMemberSchema,
	addEpisodeSchema,
	addSelfNoteSchema,
	updateSharedSchema,
	updateMemberSchema,
	updateEpisodeSchema,
	updateSelfNoteSchema,
	updateMemberProfileSchema,
	deleteMemorySchema,
]);

/** 記憶統合用 LLM 応答の全体パッチスキーマ。 */
export const consolidationPatchSchema = z
	.object({
		operations: z.array(consolidationOperationSchema).max(MAX_PATCH_OPERATIONS),
	})
	.strict();

/** 検証済みの単一記憶更新操作。 */
export type ConsolidationOperation = z.infer<
	typeof consolidationOperationSchema
>;

/** 検証済みの記憶統合パッチ。 */
export type ConsolidationPatch = z.infer<typeof consolidationPatchSchema>;

function stripOuterJsonFence(rawText: string): string {
	const trimmed = rawText.trim();
	const matched = MARKDOWN_JSON_FENCE_PATTERN.exec(trimmed);
	return matched ? matched[1].trim() : trimmed;
}

/**
 * LLM の応答本文から JSON パッチを解析・厳格検証する。
 * 不正 JSON またはスキーマ違反時は本文を含まない `ConsolidationParseError` を送出する。
 */
export function parseConsolidationPatch(rawText: string): ConsolidationPatch {
	const candidate = stripOuterJsonFence(rawText);
	if (candidate.length === 0) {
		throw new ConsolidationParseError(
			"invalid_json",
			"Consolidation LLM output was empty",
		);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(candidate);
	} catch {
		throw new ConsolidationParseError(
			"invalid_json",
			"Consolidation LLM output was not valid JSON",
		);
	}
	const validated = consolidationPatchSchema.safeParse(parsed);
	if (!validated.success) {
		throw new ConsolidationParseError(
			"schema_violation",
			"Consolidation patch failed schema validation",
		);
	}
	return validated.data;
}
