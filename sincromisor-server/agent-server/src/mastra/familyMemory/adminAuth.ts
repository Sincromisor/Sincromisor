/**
 * 家族記憶メンテナンス API 向けの管理者認可境界を提供する。
 *
 * 現行フェーズでは Mastra の `SimpleAuth`（管理者トークン / Cookie）で認証済み要求のみを
 * `admin` として許可する。将来 Passkey 認証とユーザー別ロール（`admin` / `member` / `guest`）を
 * 導入する際は、本モジュールの認可関数実装を差し替えるだけで全管理ルートへ適用できる。
 */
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

/**
 * 既存の `SimpleAuth` を用いて家族記憶メンテナンス API の管理者認可を実行する。
 * 未認証または不正トークンの要求は HTTP 401（`unauthenticated`）として拒否する。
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
	return {
		authorized: true,
		principal: {
			id,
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
