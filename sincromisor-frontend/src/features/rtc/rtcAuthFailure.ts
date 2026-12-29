import { RtcSignalingHttpError, type RtcSignalingOperation } from "./rtcSignalingHttp";

/** RTCシグナリングの認証・認可失敗（HTTP 401/403）を表す通知ペイロード。 */
export type RtcSignalingAuthFailure = {
    operation: RtcSignalingOperation;
    status: 401 | 403;
};

/** RTCシグナリング失敗の認証観点での分類。 */
export type RtcSignalingFailureKind = "unauthenticated" | "forbidden" | "other";

const authFailureListeners = new Set<(failure: RtcSignalingAuthFailure) => void>();

/**
 * 例外を未認証（401）・権限不足/所有者不一致（403）・その他へ分類する。
 * 自動再試行しない認証/認可失敗を上位UI（/auth/誘導など）で判定する境界として使う。
 */
export function classifyRtcSignalingFailure(error: unknown): RtcSignalingFailureKind {
    if (error instanceof RtcSignalingHttpError) {
        if (error.status === 401) return "unauthenticated";
        if (error.status === 403) return "forbidden";
    }
    return "other";
}

/** RTCシグナリングの401または403失敗であるかを判定する。 */
export function isRtcAuthFailure(error: unknown): boolean {
    return classifyRtcSignalingFailure(error) !== "other";
}

/**
 * `/offer`・`/candidate` の HTTP 401/403 通知を購読し、解除関数を返す。
 * 会話画面ガードはこの購読を通じて未認証応答時に `/auth/` へ誘導する。
 */
export function subscribeRtcAuthFailure(
    listener: (failure: RtcSignalingAuthFailure) => void,
): () => void {
    authFailureListeners.add(listener);
    return () => {
        authFailureListeners.delete(listener);
    };
}

/** HTTP 401/403 確定時に購読中のハンドラへ同期通知する。 */
export function notifyRtcAuthFailure(failure: RtcSignalingAuthFailure): void {
    for (const listener of authFailureListeners) {
        listener(failure);
    }
}
