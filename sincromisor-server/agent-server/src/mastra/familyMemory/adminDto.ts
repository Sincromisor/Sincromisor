/**
 * 家族記憶メンテナンス HTTP API の応答 DTO 型とリポジトリレコードからの変換を提供する。
 *
 * REST 応答は設計契約に合わせて `snake_case` で統一し、欠損項目は `null` ではなくキー省略で表す。
 */
import type {
	FamilyEpisode,
	FamilyMember,
	FamilyMemberMemory,
	FamilyMemberRole,
	FamilySelfNote,
	FamilySharedMemory,
} from "./types.js";

/** 管理 API が返す記憶アイテム DTO（`kind` による判別共用体）。 */
export type AdminMemoryItem =
	| {
			kind: "shared";
			id: string;
			category: string;
			content: string;
			importance: number;
			source_session_id?: string;
			created_at: string;
			updated_at: string;
	  }
	| {
			kind: "member";
			id: string;
			user_id: string;
			category: string;
			content: string;
			importance: number;
			source_session_id?: string;
			created_at: string;
			updated_at: string;
	  }
	| {
			kind: "episode";
			id: string;
			session_id: string;
			speaker_user_id: string;
			occurred_at: string;
			summary: string;
			keywords: string;
			created_at: string;
	  }
	| {
			kind: "self_note";
			id: string;
			content: string;
			importance: number;
			created_at: string;
			updated_at: string;
	  };

/** 管理 API が返す家族メンバー DTO。 */
export type AdminFamilyMember = {
	user_id: string;
	display_name: string;
	nickname?: string;
	relationship?: string;
	role: FamilyMemberRole;
	created_at: string;
	updated_at: string;
};

/** 共有記憶レコードを管理 API の応答 DTO へ変換する。 */
export function toSharedDto(record: FamilySharedMemory): AdminMemoryItem {
	return {
		kind: "shared",
		id: record.id,
		category: record.category,
		content: record.content,
		importance: record.importance,
		...(record.sourceSessionId !== undefined
			? { source_session_id: record.sourceSessionId }
			: {}),
		created_at: record.createdAt,
		updated_at: record.updatedAt,
	};
}

/** メンバー記憶レコードを管理 API の応答 DTO へ変換する。 */
export function toMemberItemDto(record: FamilyMemberMemory): AdminMemoryItem {
	return {
		kind: "member",
		id: record.id,
		user_id: record.userId,
		category: record.category,
		content: record.content,
		importance: record.importance,
		...(record.sourceSessionId !== undefined
			? { source_session_id: record.sourceSessionId }
			: {}),
		created_at: record.createdAt,
		updated_at: record.updatedAt,
	};
}

/** エピソード記憶レコードを管理 API の応答 DTO へ変換する。 */
export function toEpisodeDto(record: FamilyEpisode): AdminMemoryItem {
	return {
		kind: "episode",
		id: record.id,
		session_id: record.sessionId,
		speaker_user_id: record.speakerUserId,
		occurred_at: record.occurredAt,
		summary: record.summary,
		keywords: record.keywords,
		created_at: record.createdAt,
	};
}

/** 自己成長メモレコードを管理 API の応答 DTO へ変換する。 */
export function toSelfNoteDto(record: FamilySelfNote): AdminMemoryItem {
	return {
		kind: "self_note",
		id: record.id,
		content: record.content,
		importance: record.importance,
		created_at: record.createdAt,
		updated_at: record.updatedAt,
	};
}

/** 家族メンバーレコードを管理 API の応答 DTO へ変換する。 */
export function toMemberDto(member: FamilyMember): AdminFamilyMember {
	return {
		user_id: member.userId,
		display_name: member.displayName,
		...(member.nickname !== undefined ? { nickname: member.nickname } : {}),
		...(member.relationship !== undefined
			? { relationship: member.relationship }
			: {}),
		role: member.role,
		created_at: member.createdAt,
		updated_at: member.updatedAt,
	};
}
