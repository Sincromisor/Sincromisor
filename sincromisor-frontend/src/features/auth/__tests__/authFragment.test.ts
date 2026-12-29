import { describe, expect, it, vi } from "vitest";
import {
    buildAuthRedirectUrl,
    consumeAuthFragmentFromLocation,
    formatNextPathLabel,
    parseAuthFragment,
    resolveExplicitNextPath,
    resolveSafeNextPath,
} from "../authFragment";

describe("authFragment", () => {
    it("bootstrap / invite / recovery のフラグメントからトークンを抽出する", () => {
        expect(parseAuthFragment("#bootstrap=boot-token-123")).toEqual({
            kind: "bootstrap",
            token: "boot-token-123",
        });
        expect(parseAuthFragment("#invite=inv%2D456&extra=ignored")).toEqual({
            kind: "invite",
            token: "inv-456",
        });
        expect(parseAuthFragment("#recovery=rec_789")).toEqual({
            kind: "recovery",
            token: "rec_789",
        });
    });

    it("空・未対応のフラグメントは undefined を返す", () => {
        expect(parseAuthFragment("")).toBeUndefined();
        expect(parseAuthFragment("#")).toBeUndefined();
        expect(parseAuthFragment("#invite=")).toBeUndefined();
        expect(parseAuthFragment("#unknown=abc")).toBeUndefined();
    });

    it("location.hash を消費した直後に history.replaceState でフラグメントを除去する", () => {
        const replaceState = vi.fn();
        const fakeWindow = {
            location: {
                pathname: "/auth/",
                search: "?next=%2Fsimple-vrm%2F",
                hash: "#invite=secret-token-value",
            },
            history: { replaceState },
        };
        const consumed = consumeAuthFragmentFromLocation(fakeWindow);
        expect(consumed).toEqual({
            kind: "invite",
            token: "secret-token-value",
        });
        expect(replaceState).toHaveBeenCalledTimes(1);
        expect(replaceState).toHaveBeenCalledWith(null, "", "/auth/?next=%2Fsimple-vrm%2F");
    });

    it("next パラメータは安全な同一オリジン相対パスのみ受理し、外部 URL や /auth は拒否する", () => {
        expect(resolveSafeNextPath("?next=%2Fsimple-vrm%2F%3FtalkMode%3Dchat")).toBe(
            "/simple-vrm/?talkMode=chat",
        );
        expect(resolveSafeNextPath("?next=%2Fadmin%2F")).toBe("/admin/");
        expect(resolveSafeNextPath("?next=https%3A%2F%2Fevil.example")).toBe("/simple-vrm/");
        expect(resolveSafeNextPath("?next=%2F%2Fevil.example")).toBe("/simple-vrm/");
        expect(resolveSafeNextPath("?next=%2F%09%2Fevil.example")).toBe("/simple-vrm/");
        expect(resolveSafeNextPath("?next=%2F%0A%2Fevil.example")).toBe("/simple-vrm/");
        expect(resolveSafeNextPath("?next=%2Fauth%2F")).toBe("/simple-vrm/");
        expect(resolveSafeNextPath("")).toBe("/simple-vrm/");
    });

    it("現在のパスとクエリから /auth/?next=... を組み立てる", () => {
        expect(buildAuthRedirectUrl("/simple-vrm/", "?talkMode=chat")).toBe(
            "/auth/?next=%2Fsimple-vrm%2F%3FtalkMode%3Dchat",
        );
    });

    it("明示的な next 指定の有無と戻り先ラベルを正しく判定する", () => {
        expect(resolveExplicitNextPath("")).toBeUndefined();
        expect(resolveExplicitNextPath("?next=https%3A%2F%2Fevil.example")).toBeUndefined();
        expect(resolveExplicitNextPath("?next=%2Fadmin%2F")).toBe("/admin/");
        expect(formatNextPathLabel("/admin/")).toBe("管理者コンソールへ戻る");
        expect(formatNextPathLabel("/")).toBe("トップページへ戻る");
        expect(formatNextPathLabel("/simple-vrm/")).toBe("会話画面へ進む");
    });
});
