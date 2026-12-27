/**
 * 家族記憶アイテム（共有記憶・メンバー記憶・エピソード・自己成長メモ）の一覧取得・FTS5 検索を提供する。
 *
 * 読み取り専用操作のため SQLite の書き込みトランザクションを獲得せず、進行中の会話応答を阻害しない。
 */
import {
	type AdminMemoryItem,
	toEpisodeDto,
	toMemberItemDto,
	toSelfNoteDto,
	toSharedDto,
} from "./adminDto.js";
import type { ListItemsQuery } from "./adminSchemas.js";
import type { FamilyMemoryRepository } from "./repository.js";
import type { FtsSourceType } from "./types.js";

const REPOSITORY_SCAN_LIMIT = 500 as const;

function itemTimestamp(item: AdminMemoryItem): string {
	return item.kind === "episode" ? item.occurred_at : item.updated_at;
}

function matchesCategory(
	item: AdminMemoryItem,
	category: string | undefined,
): boolean {
	if (category === undefined) return true;
	return (
		(item.kind === "shared" || item.kind === "member") &&
		item.category === category
	);
}

async function hydrateItem(
	repository: FamilyMemoryRepository,
	sourceType: FtsSourceType,
	id: string,
): Promise<AdminMemoryItem | undefined> {
	if (sourceType === "shared") {
		const row = await repository.getSharedMemory(id);
		return row ? toSharedDto(row) : undefined;
	}
	if (sourceType === "member") {
		const row = await repository.getMemberMemory(id);
		return row ? toMemberItemDto(row) : undefined;
	}
	if (sourceType === "episode") {
		const row = await repository.getEpisode(id);
		return row ? toEpisodeDto(row) : undefined;
	}
	const row = await repository.getSelfNote(id);
	return row ? toSelfNoteDto(row) : undefined;
}

async function searchItemsByFts(
	repository: FamilyMemoryRepository,
	query: ListItemsQuery,
): Promise<AdminMemoryItem[]> {
	if (!query.query) return [];
	const hits = await repository.searchFts(query.query, {
		...(query.kind ? { sourceTypes: [query.kind] } : {}),
		...(query.user_id ? { userId: query.user_id } : {}),
		limit: REPOSITORY_SCAN_LIMIT,
	});
	const matched: AdminMemoryItem[] = [];
	for (const hit of hits) {
		const item = await hydrateItem(repository, hit.sourceType, hit.recordId);
		if (item && matchesCategory(item, query.category)) {
			matched.push(item);
		}
	}
	return matched;
}

async function fetchKindItems(
	repository: FamilyMemoryRepository,
	kind: FtsSourceType,
	userId: string | undefined,
): Promise<AdminMemoryItem[]> {
	if (kind === "shared") {
		return (await repository.listSharedMemories(REPOSITORY_SCAN_LIMIT)).map(
			toSharedDto,
		);
	}
	if (kind === "member") {
		const rows = userId
			? await repository.listMemberMemories(userId, REPOSITORY_SCAN_LIMIT)
			: await repository.listAllMemberMemories(REPOSITORY_SCAN_LIMIT);
		return rows.map(toMemberItemDto);
	}
	if (kind === "episode") {
		const rows = await repository.listEpisodes(REPOSITORY_SCAN_LIMIT);
		return rows
			.filter((row) => !userId || row.speakerUserId === userId)
			.map(toEpisodeDto);
	}
	return (await repository.listSelfNotes(REPOSITORY_SCAN_LIMIT)).map(
		toSelfNoteDto,
	);
}

async function listItemsWithoutQuery(
	repository: FamilyMemoryRepository,
	query: ListItemsQuery,
): Promise<AdminMemoryItem[]> {
	const kinds: readonly FtsSourceType[] = query.kind
		? [query.kind]
		: ["shared", "member", "episode", "self_note"];
	const collected: AdminMemoryItem[] = [];
	for (const kind of kinds) {
		if (query.category && kind !== "shared" && kind !== "member") continue;
		if (query.user_id && kind !== "member" && kind !== "episode") continue;
		collected.push(...(await fetchKindItems(repository, kind, query.user_id)));
	}
	const filtered = collected.filter((item) =>
		matchesCategory(item, query.category),
	);
	if (kinds.length > 1) {
		filtered.sort(
			(a, b) =>
				itemTimestamp(b).localeCompare(itemTimestamp(a)) ||
				a.kind.localeCompare(b.kind) ||
				a.id.localeCompare(b.id),
		);
	}
	return filtered;
}

/** 管理者向けの記憶一覧・FTS5 検索を実行し、件数上限とオフセットで安全に切り出す。 */
export async function listAdminItems(
	repository: FamilyMemoryRepository,
	query: ListItemsQuery,
): Promise<{
	items: AdminMemoryItem[];
	total: number;
	limit: number;
	offset: number;
}> {
	const all = query.query
		? await searchItemsByFts(repository, query)
		: await listItemsWithoutQuery(repository, query);
	return {
		items: all.slice(query.offset, query.offset + query.limit),
		total: all.length,
		limit: query.limit,
		offset: query.offset,
	};
}
