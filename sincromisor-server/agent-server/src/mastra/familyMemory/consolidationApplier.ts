/**
 * 検証済みの記憶統合パッチを単一トランザクションで LibSQL へ反映し、
 * 対象キュー行を同時に `done` へ遷移させる。
 *
 * 存在しない記憶 ID への更新・削除や未知メンバーへの書き込みを検出した場合は
 * 例外を送出してトランザクション全体をロールバックし、既存記憶の破壊を防ぐ。
 */
import type {
	ConsolidationOperation,
	ConsolidationPatch,
} from "./consolidationSchema.js";
import type { FamilyMemoryRepository, FamilyMemoryTx } from "./repository.js";
import type { FamilyConsolidationQueueItem } from "./types.js";

/** 記憶統合パッチ適用による種別ごとの変更件数。 */
export type ConsolidationApplyCounts = {
	added: number;
	updated: number;
	deleted: number;
};

/** 記憶統合パッチの整合性不備（存在しない ID・未知メンバー等）を表すエラー。 */
export class ConsolidationApplyError extends Error {
	readonly reason: "invalid_target_id" | "unknown_member";

	constructor(reason: "invalid_target_id" | "unknown_member", message: string) {
		super(message);
		this.name = "ConsolidationApplyError";
		this.reason = reason;
	}
}

type ApplyContext = {
	batchSpeakerIds: ReadonlySet<string>;
	sourceSessionId: string;
	defaultOccurredAt: string;
};

async function ensureAllowedMember(
	tx: FamilyMemoryTx,
	userId: string,
	batchSpeakerIds: ReadonlySet<string>,
): Promise<void> {
	const existing = await tx.getMember(userId);
	if (existing) return;
	if (!batchSpeakerIds.has(userId)) {
		throw new ConsolidationApplyError(
			"unknown_member",
			"Consolidation patch referenced an unregistered member outside batch",
		);
	}
	await tx.upsertMember({
		userId,
		displayName: userId,
		role: "member",
	});
}

async function applyAddOperation(
	tx: FamilyMemoryTx,
	operation: Extract<ConsolidationOperation, { op: "add" }>,
	context: ApplyContext,
): Promise<void> {
	if (operation.kind === "shared") {
		await tx.createSharedMemory({
			category: operation.category,
			content: operation.content,
			importance: operation.importance,
			sourceSessionId: context.sourceSessionId,
		});
		return;
	}
	if (operation.kind === "member") {
		await ensureAllowedMember(tx, operation.user_id, context.batchSpeakerIds);
		await tx.createMemberMemory({
			userId: operation.user_id,
			category: operation.category,
			content: operation.content,
			importance: operation.importance,
			sourceSessionId: context.sourceSessionId,
		});
		return;
	}
	if (operation.kind === "episode") {
		if (
			!context.batchSpeakerIds.has(operation.speaker_user_id) &&
			!(await tx.getMember(operation.speaker_user_id))
		) {
			throw new ConsolidationApplyError(
				"unknown_member",
				"Episode references an unknown speaker",
			);
		}
		await tx.createEpisode({
			sessionId: context.sourceSessionId,
			speakerUserId: operation.speaker_user_id,
			occurredAt: operation.occurred_at ?? context.defaultOccurredAt,
			summary: operation.summary,
			keywords: operation.keywords ?? "",
		});
		return;
	}
	await tx.createSelfNote({
		content: operation.content,
		importance: operation.importance,
	});
}

async function applyMemberProfileUpdate(
	tx: FamilyMemoryTx,
	operation: Extract<
		ConsolidationOperation,
		{ op: "update"; kind: "member_profile" }
	>,
	batchSpeakerIds: ReadonlySet<string>,
): Promise<void> {
	const existing = await tx.getMember(operation.user_id);
	if (!existing && !batchSpeakerIds.has(operation.user_id)) {
		throw new ConsolidationApplyError(
			"unknown_member",
			"Consolidation patch attempted to update profile of unknown member",
		);
	}
	await tx.upsertMember({
		userId: operation.user_id,
		displayName:
			operation.display_name ?? existing?.displayName ?? operation.user_id,
		nickname: operation.nickname ?? existing?.nickname,
		relationship: operation.relationship ?? existing?.relationship,
		// 既存の権限ロールを必ず保持し、自律統合による権限昇格を防ぐ。
		role: existing?.role ?? "member",
	});
}

async function applyUpdateOperation(
	tx: FamilyMemoryTx,
	operation: Extract<ConsolidationOperation, { op: "update" }>,
	context: ApplyContext,
): Promise<void> {
	if (operation.kind === "member_profile") {
		await applyMemberProfileUpdate(tx, operation, context.batchSpeakerIds);
		return;
	}
	let updated: unknown;
	if (operation.kind === "shared") {
		updated = await tx.updateSharedMemory(operation.id, {
			category: operation.category,
			content: operation.content,
			importance: operation.importance,
		});
	} else if (operation.kind === "member") {
		updated = await tx.updateMemberMemory(operation.id, {
			category: operation.category,
			content: operation.content,
			importance: operation.importance,
		});
	} else if (operation.kind === "episode") {
		updated = await tx.updateEpisode(operation.id, {
			summary: operation.summary,
			keywords: operation.keywords,
			occurredAt: operation.occurred_at,
		});
	} else {
		updated = await tx.updateSelfNote(operation.id, {
			content: operation.content,
			importance: operation.importance,
		});
	}
	if (!updated) {
		throw new ConsolidationApplyError(
			"invalid_target_id",
			`Update target id was not found for ${operation.kind}`,
		);
	}
}

async function applyDeleteOperation(
	tx: FamilyMemoryTx,
	operation: Extract<ConsolidationOperation, { op: "delete" }>,
): Promise<void> {
	let deleted = false;
	if (operation.kind === "shared") {
		deleted = await tx.deleteSharedMemory(operation.id);
	} else if (operation.kind === "member") {
		deleted = await tx.deleteMemberMemory(operation.id);
	} else if (operation.kind === "episode") {
		deleted = await tx.deleteEpisode(operation.id);
	} else {
		deleted = await tx.deleteSelfNote(operation.id);
	}
	if (!deleted) {
		throw new ConsolidationApplyError(
			"invalid_target_id",
			"Delete target id was not found",
		);
	}
}

/**
 * 検証済みパッチの全操作とキュー行の `done` 遷移を単一 LibSQL トランザクションで適用する。
 */
export async function applyConsolidationPatch({
	repository,
	patch,
	queueItems,
}: {
	repository: FamilyMemoryRepository;
	patch: ConsolidationPatch;
	queueItems: readonly FamilyConsolidationQueueItem[];
}): Promise<ConsolidationApplyCounts> {
	const latest = queueItems[queueItems.length - 1];
	if (!latest) {
		return { added: 0, updated: 0, deleted: 0 };
	}
	const context: ApplyContext = {
		batchSpeakerIds: new Set(queueItems.map((item) => item.userId)),
		sourceSessionId: latest.sessionId,
		defaultOccurredAt: latest.committedAt,
	};

	return repository.withTransaction(async (tx) => {
		const counts: ConsolidationApplyCounts = {
			added: 0,
			updated: 0,
			deleted: 0,
		};
		for (const operation of patch.operations) {
			if (operation.op === "add") {
				await applyAddOperation(tx, operation, context);
				counts.added += 1;
			} else if (operation.op === "update") {
				await applyUpdateOperation(tx, operation, context);
				counts.updated += 1;
			} else {
				await applyDeleteOperation(tx, operation);
				counts.deleted += 1;
			}
		}
		for (const item of queueItems) {
			await tx.updateConsolidationStatus(item.id, "done");
		}
		return counts;
	});
}
