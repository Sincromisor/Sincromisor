/**
 * トップページ（`/`）向けの軽量認証導線コントローラー。
 *
 * React や RTC を読み込まないトップページの方針を維持し、`GET /api/v1/auth/me` が
 * `mode === "passkey"` を返したときだけヘッダーへ認証・管理リンクを追加し、
 * 非 `admin` 利用者へ音声診断が管理者専用である旨を示す。
 * `disabled` または API 未提供環境では DOM を一切変更しない。
 */

type MainAuthMe = {
    mode: "disabled" | "passkey";
    authenticated: boolean;
    user?: {
        role?: "admin" | "member" | "guest";
    } | null;
};

/** 応答オブジェクトがトップページ導線に必要な最小 `auth/me` 形状を満たすか判定する。 */
function parseMainAuthMe(raw: unknown): MainAuthMe | undefined {
    if (typeof raw !== "object" || raw === null) return undefined;
    const candidate = raw as Record<string, unknown>;
    if (candidate.mode !== "disabled" && candidate.mode !== "passkey") return undefined;
    if (typeof candidate.authenticated !== "boolean") return undefined;
    const user =
        typeof candidate.user === "object" && candidate.user !== null
            ? (candidate.user as { role?: "admin" | "member" | "guest" })
            : undefined;
    return {
        mode: candidate.mode,
        authenticated: candidate.authenticated,
        user,
    };
}

/** 認証状態に応じてトップページのヘッダー導線と音声診断の管理者専用注記を反映する。 */
export function applyMainAuthNavigation(doc: Document, me: MainAuthMe): void {
    if (me.mode !== "passkey") return;

    const header = doc.querySelector("header");
    if (header && !header.querySelector(".auth-nav")) {
        const nav = doc.createElement("nav");
        nav.className = "auth-nav";
        nav.setAttribute("aria-label", "アカウント");

        const authLink = doc.createElement("a");
        authLink.href = "/auth/";
        authLink.textContent = me.authenticated ? "Passkey 管理" : "サインイン";
        nav.appendChild(authLink);

        if (me.authenticated && me.user?.role === "admin") {
            const adminLink = doc.createElement("a");
            adminLink.href = "/admin/";
            adminLink.textContent = "管理者コンソール";
            nav.appendChild(adminLink);
        }
        header.appendChild(nav);
    }

    const isAdmin = me.authenticated && me.user?.role === "admin";
    const soundSection = doc.getElementById("sound");
    if (!isAdmin && soundSection && !soundSection.querySelector(".admin-only-note")) {
        const note = doc.createElement("p");
        note.className = "admin-only-note";
        note.textContent =
            "※ 音声診断（入力音声の折り返し・サンプル音声の繰り返し）は管理者専用です。";
        const contentBox = soundSection.querySelector("div");
        if (contentBox) {
            contentBox.prepend(note);
        } else {
            soundSection.appendChild(note);
        }
    }
}

/** `/api/v1/auth/me` を非同期確認し、`passkey` モード時のみトップページへ導線を反映する。 */
export async function initMainAuthNavigation(
    doc: Document = document,
    fetchFn: typeof fetch = fetch,
): Promise<void> {
    try {
        const response = await fetchFn("/api/v1/auth/me", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: { Accept: "application/json" },
        });
        if (!response.ok) return;
        const parsed = parseMainAuthMe(await response.json());
        if (!parsed) return;
        applyMainAuthNavigation(doc, parsed);
    } catch {
        // Vite 単体開発や一時的な通信失敗ではトップページの従来表示を維持する。
    }
}
