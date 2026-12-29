/**
 * 家族記憶メンテナンス API 向けの管理者認可境界を提供する。
 *
 * `SimpleAuth`（管理者トークン / Studio Cookie）の検証に加えて、`sincro-rtc` の内部プロキシが
 * 付与する `X-Sincro-Speaker-Role`（付与時は `admin` のみ許可）および `X-Sincro-Admin-User-Id`
 * （検証済み形式のみ監査ログの実行主体 ID として相関記録）を検査する。
 * ホスト直接 `127.0.0.1:4111`＋`SimpleAuth` の既存運用では両ヘッダー未指定のまま従来どおり許可する。
 */
const SAFE_ADMIN_USER_ID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;

/** `SimpleAuth` 等から現在の認証済みユーザーを取り出す最小認証リーダー境界。 */
export type SimpleAuthUserReader = {
	getCurrentUser: (request: Request) => Promise<unknown> | unknown;
};

/** 管理者認可を通過した実行主体の最小表現。監査ログ等に使う識別子のみを保持する。 */
export type FamilyMemoryAdminPrincipal = {
	id: string;
	role: "admin";
	/** Cookie のみによる認証では同一オリジンを要求する。 */
	authenticatedByCookie?: boolean;
};

/** 管理者認可の判定結果。未認証は 401、権限不足は 403 へ対応付ける。 */
export type FamilyMemoryAdminAuthResult =
	| {
			authorized: true;
			principal: FamilyMemoryAdminPrincipal;
	  }
	| {
			authorized: false;
			status: 401 | 403;
			reason: "unauthenticated" | "forbidden";
			actorUserId?: string;
	  };

/** 管理者向け記憶メンテナンス HTTP ルートが依存する認可関数境界。 */
export type FamilyMemoryAdminAuthorizer = (
	request: Request,
) => Promise<FamilyMemoryAdminAuthResult>;

function extractPrincipalId(user: unknown): string | undefined {
	if (
		typeof user === "object" &&
		user !== null &&
		"id" in user &&
		typeof user.id === "string" &&
		user.id.trim().length > 0
	) {
		return user.id.trim();
	}
	return undefined;
}

function parseValidatedAdminUserId(raw: string | null): {
	provided: boolean;
	validId?: string;
} {
	if (raw === null) return { provided: false };
	const trimmed = raw.trim();
	if (trimmed.length === 0) return { provided: false };
	if (!SAFE_ADMIN_USER_ID_PATTERN.test(trimmed)) {
		return { provided: true, validId: undefined };
	}
	return { provided: true, validId: trimmed };
}

/**
 * `SimpleAuth` と内部プロキシのロール・実行主体ヘッダーを用いて家族記憶メンテナンス API の管理者認可を実行する。
 * 未認証または不正トークンは HTTP 401（`unauthenticated`）、`X-Sincro-Speaker-Role` が `admin` 以外または
 * `X-Sincro-Admin-User-Id` 形式不正は HTTP 403（`forbidden`）として拒否する。
 */
export async function authorizeFamilyMemoryAdmin(
	auth: SimpleAuthUserReader,
	request: Request,
): Promise<FamilyMemoryAdminAuthResult> {
	const headers = new Headers(request.headers);
	headers.delete("cookie");
	// SimpleAuth は無効な Authorization でも Cookie へフォールバックする。
	const headerId = extractPrincipalId(
		await auth.getCurrentUser(
			new Request(request.url, { method: request.method, headers }),
		),
	);
	const cookie = request.headers.get("cookie");
	const cookieId =
		!headerId && cookie
			? extractPrincipalId(
					await auth.getCurrentUser(
						new Request(request.url, {
							method: request.method,
							headers: { cookie },
						}),
					),
				)
			: undefined;
	const id = headerId ?? cookieId;
	// SimpleAuth のトークン表に由来する継承プロパティは有効なユーザーIDを持たない。
	if (!id) {
		return {
			authorized: false,
			status: 401,
			reason: "unauthenticated",
		};
	}

	const adminUserHeader = parseValidatedAdminUserId(
		request.headers.get("x-sincro-admin-user-id"),
	);
	if (adminUserHeader.provided && !adminUserHeader.validId) {
		return {
			authorized: false,
			status: 403,
			reason: "forbidden",
			actorUserId: id,
		};
	}
	const effectiveActorId =
		headerId && adminUserHeader.validId ? adminUserHeader.validId : id;

	const speakerRoleHeader = request.headers.get("x-sincro-speaker-role");
	if (speakerRoleHeader !== null && speakerRoleHeader.trim().length > 0) {
		if (speakerRoleHeader.trim().toLowerCase() !== "admin") {
			return {
				authorized: false,
				status: 403,
				reason: "forbidden",
				actorUserId: effectiveActorId,
			};
		}
	}

	return {
		authorized: true,
		principal: {
			id: effectiveActorId,
			role: "admin",
			authenticatedByCookie: !headerId,
		},
	};
}

/** `SimpleAuth` インスタンスを束縛した管理者認可ヘルパーを生成する。 */
export function createSimpleAuthAdminAuthorizer(
	auth: SimpleAuthUserReader,
): FamilyMemoryAdminAuthorizer {
	return (request: Request) => authorizeFamilyMemoryAdmin(auth, request);
}
