import type { InviteKind } from "./authSchemas";

/** URL フラグメントから抽出した招待・初回設定・復旧トークン。 */
export type AuthFragmentToken = {
    kind: InviteKind;
    token: string;
};

const FRAGMENT_PREFIXES: ReadonlyArray<{ kind: InviteKind; prefix: string }> = [
    { kind: "bootstrap", prefix: "bootstrap=" },
    { kind: "invite", prefix: "invite=" },
    { kind: "recovery", prefix: "recovery=" },
] as const;

/**
 * URL フラグメント（`#bootstrap=` / `#invite=` / `#recovery=`）からトークンを抽出する。
 * クエリパラメータや localStorage ではなくフラグメントのみを受け付ける契約に対応する。
 */
export function parseAuthFragment(hash: string): AuthFragmentToken | undefined {
    const body = hash.startsWith("#") ? hash.slice(1) : hash;
    if (body === "") return undefined;
    for (const entry of FRAGMENT_PREFIXES) {
        if (!body.startsWith(entry.prefix)) continue;
        const rawValue = body.slice(entry.prefix.length);
        // 追加のパラメータ区切りが続く場合でも先頭値だけを取り出す。
        const tokenPart = rawValue.split("&")[0] ?? "";
        const decoded = safeDecodeComponent(tokenPart).trim();
        if (decoded === "") return undefined;
        return { kind: entry.kind, token: decoded };
    }
    return undefined;
}

/** フラグメント消費に必要な最小限の Location / History インターフェース。 */
export type FragmentLocationHost = {
    location: Pick<Location, "hash" | "pathname" | "search">;
    history: Pick<History, "replaceState">;
};

/**
 * 現在の `location.hash` からトークンを読み取り、直ちに履歴と URL バーからフラグメントを除去する。
 * ページ遷移や履歴参照で招待トークンが残留するのを防ぐ。
 */
export function consumeAuthFragmentFromLocation(
    targetWindow?: FragmentLocationHost,
): AuthFragmentToken | undefined {
    const win = targetWindow ?? (typeof window !== "undefined" ? window : undefined);
    if (!win) return undefined;
    const parsed = parseAuthFragment(win.location.hash);
    if (!parsed) return undefined;
    const cleanUrl = `${win.location.pathname}${win.location.search}`;
    win.history.replaceState(null, "", cleanUrl);
    return parsed;
}

function hasAsciiControlChar(value: string): boolean {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
}

/**
 * `?next=` に明示指定された安全な同一オリジン相対パスだけを返す。
 * 未指定・外部 URL・プロトコル相対 URL・ASCII 制御文字・`/auth` 自身は `undefined` を返す。
 */
export function resolveExplicitNextPath(search: string): string | undefined {
    const params = new URLSearchParams(search);
    const candidate = params.get("next")?.trim();
    if (!candidate) return undefined;
    if (
        hasAsciiControlChar(candidate) ||
        !candidate.startsWith("/") ||
        candidate.startsWith("//") ||
        candidate.includes("\\")
    ) {
        return undefined;
    }
    if (candidate.startsWith("/auth")) return undefined;
    return candidate;
}

/**
 * `?next=` の戻り先パスを検証し、安全な同一オリジン相対パスまたは既定先を返す。
 */
export function resolveSafeNextPath(search: string, fallback = "/simple-vrm/"): string {
    return resolveExplicitNextPath(search) ?? fallback;
}

/** 戻り先パスに応じた日本語ボタン文言を返す。 */
export function formatNextPathLabel(nextPath: string): string {
    if (nextPath.startsWith("/admin")) {
        return "管理者コンソールへ戻る";
    }
    if (nextPath === "/") {
        return "トップページへ戻る";
    }
    return "会話画面へ進む";
}

/** 認証が必要な画面から `/auth/` へ遷移するためのリダイレクト URL を組み立てる。 */
export function buildAuthRedirectUrl(currentPathname: string, currentSearch: string): string {
    const nextCandidate = `${currentPathname}${currentSearch}`;
    const safeNext = resolveSafeNextPath(`?next=${encodeURIComponent(nextCandidate)}`);
    return `/auth/?next=${encodeURIComponent(safeNext)}`;
}

function safeDecodeComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        // 不正なパーセントエンコードでも例外で画面初期化を止めず生文字列で検証へ渡す。
        return value;
    }
}
