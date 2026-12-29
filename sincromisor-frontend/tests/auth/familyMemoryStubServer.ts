import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type StubMemoryItem =
    | {
          kind: "shared";
          id: string;
          category: string;
          content: string;
          importance: number;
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

type StubFamilyMember = {
    user_id: string;
    display_name: string;
    nickname?: string;
    relationship?: string;
    role: string;
    created_at: string;
    updated_at: string;
};

/** 起動済み家族記憶スタブサーバーのハンドル。 */
export type FamilyMemoryStubHandle = {
    url: string;
    observedAdminUserIds: string[];
    seedSharedItems: (count: number) => void;
    close: () => Promise<void>;
};

/**
 * `sincro-rtc` の家族記憶管理プロキシ契約を検証するインメモリ HTTP スタブを起動する。
 *
 * `Authorization: Bearer`、`X-Sincro-Speaker-Role: admin`、`X-Sincro-Admin-User-Id` の
 * 3 ヘッダーを検証し、記憶の CRUD・検索とメンバープロフィールの upsert を提供する。
 */
export async function startFamilyMemoryStubServer(
    expectedToken: string,
): Promise<FamilyMemoryStubHandle> {
    const items = new Map<string, StubMemoryItem>();
    const members = new Map<string, StubFamilyMember>();
    const observedAdminUserIds: string[] = [];
    let sequence = 0;

    const server: Server = createServer(async (req, res) => {
        if (!verifyAdminHeaders(req, expectedToken, observedAdminUserIds)) {
            writeJson(res, 403, { error: "Forbidden" });
            return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const pathname = url.pathname;

        if (pathname === "/api/sincro/family-memory/items" && req.method === "GET") {
            const list = filterItems([...items.values()], url.searchParams);
            const rawLimit = Number(url.searchParams.get("limit") ?? "50");
            const rawOffset = Number(url.searchParams.get("offset") ?? "0");
            const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 50;
            const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
            writeJson(res, 200, {
                items: list.slice(offset, offset + limit),
                total: list.length,
                limit,
                offset,
            });
            return;
        }
        if (pathname === "/api/sincro/family-memory/items" && req.method === "POST") {
            const body = await readJsonObject(req);
            sequence += 1;
            const now = new Date().toISOString();
            const created = buildCreatedItem(`mem-${sequence}`, body, now);
            items.set(created.id, created);
            writeJson(res, 201, { item: created });
            return;
        }
        if (pathname.startsWith("/api/sincro/family-memory/items/")) {
            const id = decodeURIComponent(
                pathname.slice("/api/sincro/family-memory/items/".length),
            );
            const existing = items.get(id);
            if (!existing) {
                writeJson(res, 404, { error: "Not Found" });
                return;
            }
            if (req.method === "PATCH") {
                const body = await readJsonObject(req);
                const updated = applyItemPatch(existing, body, new Date().toISOString());
                items.set(id, updated);
                writeJson(res, 200, { item: updated });
                return;
            }
            if (req.method === "DELETE") {
                items.delete(id);
                writeJson(res, 200, { deleted: true, id, kind: existing.kind });
                return;
            }
        }
        if (pathname === "/api/sincro/family-memory/members" && req.method === "GET") {
            const list = [...members.values()];
            writeJson(res, 200, { members: list, total: list.length, limit: 100, offset: 0 });
            return;
        }
        if (pathname.startsWith("/api/sincro/family-memory/members/") && req.method === "PUT") {
            const userId = decodeURIComponent(
                pathname.slice("/api/sincro/family-memory/members/".length),
            );
            const body = await readJsonObject(req);
            const now = new Date().toISOString();
            const prev = members.get(userId);
            const saved: StubFamilyMember = {
                user_id: userId,
                display_name: readString(body, "display_name") ?? userId,
                nickname: readString(body, "nickname"),
                relationship: readString(body, "relationship"),
                role: readString(body, "role") ?? "member",
                created_at: prev?.created_at ?? now,
                updated_at: now,
            };
            members.set(userId, saved);
            writeJson(res, prev ? 200 : 201, { member: saved });
            return;
        }
        writeJson(res, 404, { error: "Not Found" });
    });

    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") {
        throw new Error("Failed to resolve family-memory stub listen address.");
    }
    const { port } = address as AddressInfo; // reason: net.Server.address() のオブジェクト分岐を明示するため。

    return {
        url: `http://127.0.0.1:${port}`,
        observedAdminUserIds,
        seedSharedItems: (count: number) => {
            const now = new Date().toISOString();
            for (let i = 1; i <= count; i += 1) {
                sequence += 1;
                const id = `seed-${sequence}`;
                items.set(id, {
                    kind: "shared",
                    id,
                    category: "fact",
                    content: `シード記憶 #${i}`,
                    importance: 3,
                    created_at: now,
                    updated_at: now,
                });
            }
        },
        close: () =>
            new Promise<void>((resolve, reject) => {
                server.close((err) => (err ? reject(err) : resolve()));
            }),
    };
}

function verifyAdminHeaders(
    req: IncomingMessage,
    expectedToken: string,
    observedAdminUserIds: string[],
): boolean {
    if (req.headers.authorization !== `Bearer ${expectedToken}`) return false;
    if (req.headers["x-sincro-speaker-role"] !== "admin") return false;
    const adminUserId = req.headers["x-sincro-admin-user-id"];
    if (typeof adminUserId !== "string" || adminUserId.trim() === "") return false;
    if (req.headers.cookie !== undefined) return false;
    observedAdminUserIds.push(adminUserId);
    return true;
}

function filterItems(list: StubMemoryItem[], params: URLSearchParams): StubMemoryItem[] {
    const kind = params.get("kind");
    const userId = params.get("user_id");
    const query = params.get("query")?.trim().toLowerCase() ?? "";
    return list.filter((item) => {
        if (kind && item.kind !== kind) return false;
        if (userId) {
            const owner =
                item.kind === "member"
                    ? item.user_id
                    : item.kind === "episode"
                      ? item.speaker_user_id
                      : undefined;
            if (owner !== userId) return false;
        }
        if (query !== "") {
            const text =
                item.kind === "episode" ? `${item.summary} ${item.keywords}` : item.content;
            return text.toLowerCase().includes(query);
        }
        return true;
    });
}

function buildCreatedItem(id: string, body: Record<string, unknown>, now: string): StubMemoryItem {
    const kind = readString(body, "kind");
    if (kind === "member") {
        return {
            kind: "member",
            id,
            user_id: readString(body, "user_id") ?? "unknown",
            category: readString(body, "category") ?? "fact",
            content: readString(body, "content") ?? "",
            importance: readNumber(body, "importance") ?? 3,
            created_at: now,
            updated_at: now,
        };
    }
    if (kind === "episode") {
        return {
            kind: "episode",
            id,
            session_id: readString(body, "session_id") ?? `sess-${id}`,
            speaker_user_id: readString(body, "speaker_user_id") ?? "unknown",
            occurred_at: readString(body, "occurred_at") ?? now,
            summary: readString(body, "summary") ?? "",
            keywords: readString(body, "keywords") ?? "",
            created_at: now,
        };
    }
    if (kind === "self_note") {
        return {
            kind: "self_note",
            id,
            content: readString(body, "content") ?? "",
            importance: readNumber(body, "importance") ?? 3,
            created_at: now,
            updated_at: now,
        };
    }
    return {
        kind: "shared",
        id,
        category: readString(body, "category") ?? "fact",
        content: readString(body, "content") ?? "",
        importance: readNumber(body, "importance") ?? 3,
        created_at: now,
        updated_at: now,
    };
}

function applyItemPatch(
    item: StubMemoryItem,
    body: Record<string, unknown>,
    now: string,
): StubMemoryItem {
    if (item.kind === "episode") {
        return {
            ...item,
            summary: readString(body, "summary") ?? item.summary,
            keywords: readString(body, "keywords") ?? item.keywords,
        };
    }
    if (item.kind === "self_note") {
        return {
            ...item,
            content: readString(body, "content") ?? item.content,
            importance: readNumber(body, "importance") ?? item.importance,
            updated_at: now,
        };
    }
    return {
        ...item,
        category: readString(body, "category") ?? item.category,
        content: readString(body, "content") ?? item.content,
        importance: readNumber(body, "importance") ?? item.importance,
        updated_at: now,
    };
}

async function readJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>; // reason: JSON object 判定後の動的キー参照のため。
    }
    return {};
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
    const value = record[key];
    return typeof value === "string" ? value : undefined;
}

function readNumber(record: Record<string, unknown>, key: string): number | undefined {
    const value = record[key];
    return typeof value === "number" ? value : undefined;
}

function writeJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
}
