/**
 * 家族記憶アイテム（共有記憶・メンバー記憶・エピソード・自己成長メモ）の作成・更新・論理削除を提供する。
 *
 * すべての書き込みを `FamilyMemoryRepository.withTransaction` 内で実行し、
 * 本体テーブルと FTS5 索引の更新、および自律統合ジョブとの同時更新の原子性を保証する。
 */
import { AdminHttpError } from "./adminAudit.js";
import {
	type AdminMemoryItem,
	toEpisodeDto,
	toMemberItemDto,
	toSelfNoteDto,
	toSharedDto,
} from "./adminDto.js";
import {
	type CreateItemPayload,
	isPatchCompatibleWithKind,
	type UpdateItemPayload,
} from "./adminSchemas.js";
import type { FamilyMemoryRepository, FamilyMemoryTx } from "./repository.js";
import type { FtsSourceType } from "./types.js";

const DEFAULT_ADMIN_EPISODE_SESSION_ID = "admin-manual" as const;

async function resolveItemKind(
	tx: FamilyMemoryTx,
	id: string,
	hint?: FtsSourceType,
): Promise<FtsSourceType | undefined> {
	const candidates: readonly FtsSourceType[] = hint
		? [hint]
		: ["shared", "member", "episode", "self_note"];
	for (const kind of candidates) {
		if (kind === "shared" && (await tx.getSharedMemory(id))) return "shared";
		if (kind === "member" && (await tx.getMemberMemory(id))) return "member";
		if (kind === "episode" && (await tx.getEpisode(id))) return "episode";
		if (kind === "self_note" && (await tx.getSelfNote(id))) return "self_note";
	}
	return undefined;
}

async function applyItemPatch(
	tx: FamilyMemoryTx,
	id: string,
	kind: FtsSourceType,
	patch: UpdateItemPayload,
): Promise<AdminMemoryItem | undefined> {
	if (kind === "shared") {
		const row = await tx.updateSharedMemory(id, {
			category: patch.category,
			content: patch.content,
			importance: patch.importance,
		});
		return row ? toSharedDto(row) : undefined;
	}
	if (kind === "member") {
		const row = await tx.updateMemberMemory(id, {
			category: patch.category,
			content: patch.content,
			importance: patch.importance,
		});
		return row ? toMemberItemDto(row) : undefined;
	}
	if (kind === "episode") {
		const row = await tx.updateEpisode(id, {
			summary: patch.summary,
			keywords: patch.keywords,
			occurredAt: patch.occurred_at,
		});
		return row ? toEpisodeDto(row) : undefined;
	}
	const row = await tx.updateSelfNote(id, {
		content: patch.content,
		importance: patch.importance,
	});
	return row ? toSelfNoteDto(row) : undefined;
}

/** 共有記憶・メンバー記憶・エピソード・自己成長メモを単一トランザクションで作成する。 */
export async function createAdminItem(
	repository: FamilyMemoryRepository,
	input: CreateItemPayload,
): Promise<AdminMemoryItem> {
	return repository.withTransaction(async (tx) => {
		if (input.kind === "shared") {
			return toSharedDto(
				await tx.createSharedMemory({
					category: input.category,
					content: input.content,
					importance: input.importance,
					sourceSessionId: input.source_session_id,
				}),
			);
		}
		if (input.kind === "member") {
			if (!(await tx.getMember(input.user_id))) {
				throw new AdminHttpError(
					404,
					"member_not_found",
					"Family member not found",
					"member",
				);
			}
			return toMemberItemDto(
				await tx.createMemberMemory({
					userId: input.user_id,
					category: input.category,
					content: input.content,
					importance: input.importance,
					sourceSessionId: input.source_session_id,
				}),
			);
		}
		if (input.kind === "episode") {
			return toEpisodeDto(
				await tx.createEpisode({
					sessionId: input.session_id ?? DEFAULT_ADMIN_EPISODE_SESSION_ID,
					speakerUserId: input.speaker_user_id,
					occurredAt: input.occurred_at,
					summary: input.summary,
					keywords: input.keywords,
				}),
			);
		}
		return toSelfNoteDto(
			await tx.createSelfNote({
				content: input.content,
				importance: input.importance,
			}),
		);
	});
}

/** 既存記憶をトランザクション内で特定・更新し、FTS5 索引へ即時反映する。 */
export async function updateAdminItem(
	repository: FamilyMemoryRepository,
	id: string,
	patch: UpdateItemPayload,
): Promise<AdminMemoryItem> {
	if (patch.kind && !isPatchCompatibleWithKind(patch.kind, patch)) {
		throw new AdminHttpError(
			400,
			"invalid_patch_fields",
			"Patch fields are not compatible with item kind",
			patch.kind,
		);
	}
	return repository.withTransaction(async (tx) => {
		const kind = await resolveItemKind(tx, id, patch.kind);
		if (!kind) {
			throw new AdminHttpError(
				404,
				"item_not_found",
				"Memory item not found",
				patch.kind,
			);
		}
		if (!isPatchCompatibleWithKind(kind, patch)) {
			throw new AdminHttpError(
				400,
				"invalid_patch_fields",
				"Patch fields are not compatible with item kind",
				kind,
			);
		}
		const updated = await applyItemPatch(tx, id, kind, patch);
		if (!updated) {
			throw new AdminHttpError(
				404,
				"item_not_found",
				"Memory item not found",
				kind,
			);
		}
		return updated;
	});
}

/** 既存記憶を論理削除し、同一トランザクション内で FTS5 索引から即時除外する。 */
export async function deleteAdminItem(
	repository: FamilyMemoryRepository,
	id: string,
	kindHint?: FtsSourceType,
): Promise<{ id: string; kind: FtsSourceType }> {
	return repository.withTransaction(async (tx) => {
		const kind = await resolveItemKind(tx, id, kindHint);
		if (!kind) {
			throw new AdminHttpError(
				404,
				"item_not_found",
				"Memory item not found",
				kindHint,
			);
		}
		let deleted = false;
		if (kind === "shared") deleted = await tx.deleteSharedMemory(id);
		else if (kind === "member") deleted = await tx.deleteMemberMemory(id);
		else if (kind === "episode") deleted = await tx.deleteEpisode(id);
		else deleted = await tx.deleteSelfNote(id);
		if (!deleted) {
			throw new AdminHttpError(
				404,
				"item_not_found",
				"Memory item not found",
				kind,
			);
		}
		return { id, kind };
	});
}
