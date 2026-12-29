import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { SimpleAuth } from "@mastra/core/server";
import {
	authorizeFamilyMemoryAdmin,
	createSimpleAuthAdminAuthorizer,
} from "../familyMemory/adminAuth.js";
import { handleFamilyMemoryAdminRequest } from "../familyMemory/adminRoutes.js";
import { createFamilyMemoryRepository } from "../familyMemory/repository.js";

const TEST_TOKEN = "test-family-memory-admin-token-0123456789";

function createTestAuth(): SimpleAuth<{ id: string; name: string }> {
	const tokens = Object.create(null) as Record<
		string,
		{ id: string; name: string }
	>;
	tokens[TEST_TOKEN] = { id: "local-admin", name: "ローカル管理者" };
	return new SimpleAuth({ tokens });
}

describe("authorizeFamilyMemoryAdmin role and actor correlation", () => {
	it("ホスト直接のSimpleAuth Bearer（ロールヘッダーなし）を従来どおり許可する", async () => {
		const auth = createTestAuth();
		const req = new Request("http://127.0.0.1:4111/api/sincro/family-memory/items", {
			headers: { Authorization: `Bearer ${TEST_TOKEN}` },
		});
		const result = await authorizeFamilyMemoryAdmin(auth, req);
		assert.equal(result.authorized, true);
		if (result.authorized) {
			assert.equal(result.principal.id, "local-admin");
			assert.equal(result.principal.role, "admin");
		}
	});

	it("X-Sincro-Speaker-Role が admin 以外（member / guest / 未知値）の場合は HTTP 403 で拒否する", async () => {
		const auth = createTestAuth();
		for (const role of ["member", "guest", "moderator"]) {
			const req = new Request("http://127.0.0.1:4111/api/sincro/family-memory/items", {
				headers: {
					Authorization: `Bearer ${TEST_TOKEN}`,
					"X-Sincro-Speaker-Role": role,
					"X-Sincro-Admin-User-Id": "01ADMINUSER0000000000000001",
				},
			});
			const result = await authorizeFamilyMemoryAdmin(auth, req);
			assert.deepEqual(result, {
				authorized: false,
				status: 403,
				reason: "forbidden",
				actorUserId: "01ADMINUSER0000000000000001",
			});
		}
	});

	it("X-Sincro-Admin-User-Id が形式不正の場合は HTTP 403 で拒否する", async () => {
		const auth = createTestAuth();
		const req = new Request("http://127.0.0.1:4111/api/sincro/family-memory/items", {
			headers: {
				Authorization: `Bearer ${TEST_TOKEN}`,
				"X-Sincro-Speaker-Role": "admin",
				"X-Sincro-Admin-User-Id": "invalid actor with spaces!",
			},
		});
		const result = await authorizeFamilyMemoryAdmin(auth, req);
		assert.equal(result.authorized, false);
		if (!result.authorized) {
			assert.equal(result.status, 403);
			assert.equal(result.reason, "forbidden");
		}
	});

	it("X-Sincro-Speaker-Role: admin と検証済み X-Sincro-Admin-User-Id を監査ログへ相関記録する", async (t) => {
		const auth = createTestAuth();
		const dir = await mkdtemp(join(tmpdir(), "sincro-admin-role-"));
		const repository = createFamilyMemoryRepository({
			url: `file:${join(dir, "admin-role.db")}`,
		});
		t.after(async () => {
			await repository.close();
			await rm(dir, { recursive: true, force: true });
		});
		await repository.initialize();
		const records: Array<{ message: string; fields: Record<string, unknown> }> =
			[];
		const logger = {
			info: (message: string, fields?: Record<string, unknown>) =>
				records.push({ message, fields: fields ?? {} }),
			warn: (message: string, fields?: Record<string, unknown>) =>
				records.push({ message, fields: fields ?? {} }),
			error: (message: string, fields?: Record<string, unknown>) =>
				records.push({ message, fields: fields ?? {} }),
		};

		const okResp = await handleFamilyMemoryAdminRequest(
			new Request("http://127.0.0.1:4111/api/sincro/family-memory/items", {
				headers: {
					Authorization: `Bearer ${TEST_TOKEN}`,
					"X-Sincro-Speaker-Role": "admin",
					"X-Sincro-Admin-User-Id": "01ADMINUSER0000000000000001",
				},
			}),
			{
				repository,
				authorize: createSimpleAuthAdminAuthorizer(auth),
				logger,
			},
		);
		assert.equal(okResp.status, 200);
		assert.equal(records.length, 1);
		assert.equal(records[0]?.fields.event, "family_memory_admin");
		assert.equal(
			records[0]?.fields.actor_user_id,
			"01ADMINUSER0000000000000001",
		);
		assert.equal(records[0]?.fields.outcome, "success");

		const deniedResp = await handleFamilyMemoryAdminRequest(
			new Request("http://127.0.0.1:4111/api/sincro/family-memory/items", {
				headers: {
					Authorization: `Bearer ${TEST_TOKEN}`,
					"X-Sincro-Speaker-Role": "member",
					"X-Sincro-Admin-User-Id": "01MEMBERUSER000000000000001",
				},
			}),
			{
				repository,
				authorize: createSimpleAuthAdminAuthorizer(auth),
				logger,
			},
		);
		assert.equal(deniedResp.status, 403);
		assert.equal(records.length, 2);
		assert.equal(
			records[1]?.fields.actor_user_id,
			"01MEMBERUSER000000000000001",
		);
		assert.equal(records[1]?.fields.outcome, "rejected");
		assert.equal(records[1]?.fields.status_code, 403);
	});
});
