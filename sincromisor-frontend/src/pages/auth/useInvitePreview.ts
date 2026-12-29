import { useCallback, useEffect, useRef, useState } from "react";
import { previewInviteToken } from "../../features/auth/authApiClient";
import type { RegisterPreviewResponse } from "../../features/auth/authSchemas";
import { formatAuthErrorMessage } from "../../features/auth/passkeyCeremony";

type UseInvitePreviewResult = {
    preview?: RegisterPreviewResponse;
    previewToken?: string;
    previewing: boolean;
    previewError?: string;
    requestPreview: (trimmedToken: string) => void;
    ensurePreview: (trimmedToken: string) => Promise<RegisterPreviewResponse>;
    resetPreview: () => void;
    clearPreviewError: () => void;
};

/**
 * 招待・初回管理者・端末復旧トークンの非消費プレビュー取得を管理するフック。
 *
 * `AbortController` を使って入力変更・再確認・アンマウント時に古い要求を中断し、
 * 応答順の逆転による別トークン情報の混入を防ぐ。
 */
export function useInvitePreview(
    initialToken: string | undefined,
    onPreviewResolved: (info: RegisterPreviewResponse) => void,
): UseInvitePreviewResult {
    const [preview, setPreview] = useState<RegisterPreviewResponse | undefined>(undefined);
    const [previewToken, setPreviewToken] = useState<string | undefined>(undefined);
    const [previewing, setPreviewing] = useState(false);
    const [previewError, setPreviewError] = useState<string | undefined>(undefined);
    const abortRef = useRef<AbortController | undefined>(undefined);

    const applyResolved = useCallback(
        (trimmedToken: string, info: RegisterPreviewResponse) => {
            setPreview(info);
            setPreviewToken(trimmedToken);
            onPreviewResolved(info);
        },
        [onPreviewResolved],
    );

    const requestPreview = useCallback(
        (trimmedToken: string) => {
            abortRef.current?.abort();
            const controller = new AbortController();
            abortRef.current = controller;
            setPreviewing(true);
            setPreviewError(undefined);
            void previewInviteToken(trimmedToken, controller.signal)
                .then((info) => {
                    if (controller.signal.aborted) return;
                    applyResolved(trimmedToken, info);
                })
                .catch((error: unknown) => {
                    if (controller.signal.aborted) return;
                    setPreview(undefined);
                    setPreviewToken(undefined);
                    setPreviewError(formatAuthErrorMessage(error));
                })
                .finally(() => {
                    if (!controller.signal.aborted) {
                        setPreviewing(false);
                    }
                });
        },
        [applyResolved],
    );

    const ensurePreview = useCallback(
        async (trimmedToken: string): Promise<RegisterPreviewResponse> => {
            abortRef.current?.abort();
            setPreviewing(false);
            if (previewToken === trimmedToken && preview) {
                return preview;
            }
            const info = await previewInviteToken(trimmedToken);
            applyResolved(trimmedToken, info);
            return info;
        },
        [applyResolved, preview, previewToken],
    );

    const resetPreview = useCallback(() => {
        abortRef.current?.abort();
        setPreviewing(false);
        setPreview(undefined);
        setPreviewToken(undefined);
        setPreviewError(undefined);
    }, []);

    const clearPreviewError = useCallback(() => {
        setPreviewError(undefined);
    }, []);

    useEffect(() => {
        const trimmed = initialToken?.trim();
        if (trimmed) {
            requestPreview(trimmed);
        }
        return () => {
            abortRef.current?.abort();
        };
    }, [initialToken, requestPreview]);

    return {
        preview,
        previewToken,
        previewing,
        previewError,
        requestPreview,
        ensurePreview,
        resetPreview,
        clearPreviewError,
    };
}
