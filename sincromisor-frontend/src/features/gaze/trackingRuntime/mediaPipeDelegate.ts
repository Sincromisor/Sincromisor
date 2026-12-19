/**
 * MediaPipe Tasks Vision の推論委譲先（delegate）の解決と、
 * 非同期初期化・委譲先切替・破棄に伴うモデル生存期間（世代管理）を一元管理する。
 */

export const MEDIA_PIPE_DELEGATE_PREFERENCES = ["auto", "cpu", "gpu"] as const;

/** 利用者が選択できる MediaPipe 推論委譲設定。既定は `"auto"`。 */
export type MediaPipeDelegatePreference = (typeof MEDIA_PIPE_DELEGATE_PREFERENCES)[number];

/** `@mediapipe/tasks-vision` の `baseOptions.delegate` へ渡す実行値。 */
export type MediaPipeDelegate = "CPU" | "GPU";

/** 外部入力や保存値から許容される MediaPipe 委譲設定だけを復元し、不正値は `"auto"` へ戻す。 */
export function normalizeMediaPipeDelegatePreference(value: unknown): MediaPipeDelegatePreference {
    if (value === "auto" || value === "cpu" || value === "gpu") {
        return value;
    }
    return "auto";
}

/**
 * 設定値と実行環境の User-Agent から MediaPipe 初期化時の delegate を決定する。
 *
 * `auto` では Firefox の WebGL/WASM パイプライン不安定性を避ける既存契約を維持し、
 * Firefox のみ `"CPU"`、それ以外のブラウザーでは `"GPU"` を返す。
 */
export function resolveMediaPipeDelegate(
    preference: MediaPipeDelegatePreference = "auto",
    userAgent?: string,
): MediaPipeDelegate {
    if (preference === "cpu") return "CPU";
    if (preference === "gpu") return "GPU";
    const ua = userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
    return ua.toLowerCase().includes("firefox") ? "CPU" : "GPU";
}

/**
 * MediaPipe モデルインスタンスの非同期初期化・委譲先切替・破棄を世代管理するスロット。
 *
 * 初期化進行中に別 delegate への切替や `dispose()` が呼ばれた場合、旧世代で後着した
 * モデルは即座に `close()` して破棄し、GPU リソースのリークや旧 delegate による上書きを防ぐ。
 */
export class MediaPipeModelSlot<T extends { close(): void }> {
    private instance?: T;
    private activeDelegate?: MediaPipeDelegate;
    private readonly injected: boolean;
    private generation = 0;
    private initPromise?: Promise<void>;
    private initDelegate?: MediaPipeDelegate;

    constructor(injectedInstance?: T) {
        if (injectedInstance) {
            this.instance = injectedInstance;
            this.injected = true;
        } else {
            this.injected = false;
        }
    }

    /** 現在推論に利用できるモデルインスタンスを返す。 */
    get current(): T | undefined {
        return this.instance;
    }

    /** モデルがロード済み（委譲先指定時はその委譲先でロード済み）かを返す。 */
    isLoaded(delegatePreference?: MediaPipeDelegatePreference): boolean {
        if (!this.instance) return false;
        if (this.injected || delegatePreference === undefined) return true;
        return this.activeDelegate === resolveMediaPipeDelegate(delegatePreference);
    }

    /**
     * 要求 delegate でモデルを準備する。
     * 同一 delegate でロード済みなら再利用し、別 delegate へ切り替える場合は既存モデルを解放してから再生成する。
     * 進行中の別 delegate 初期化や `dispose()` と競合した場合、旧世代の生成物は完了時に即 `close()` する。
     */
    async init(
        delegatePreference: MediaPipeDelegatePreference,
        create: (delegate: MediaPipeDelegate) => Promise<T>,
        onReady?: () => void,
        onError?: (error: unknown) => void,
    ): Promise<void> {
        const targetDelegate = resolveMediaPipeDelegate(delegatePreference);
        if (this.instance && (this.injected || this.activeDelegate === targetDelegate)) {
            return;
        }
        if (this.initPromise && this.initDelegate === targetDelegate) {
            await this.initPromise;
            return;
        }
        // 新世代へ進めることで、進行中の旧世代初期化が完了しても採用せず即時 close させる。
        const myGeneration = ++this.generation;
        if (this.instance) {
            this.instance.close();
            this.instance = undefined;
            this.activeDelegate = undefined;
        }
        this.initDelegate = targetDelegate;
        const promise = (async () => {
            try {
                const created = await create(targetDelegate);
                if (myGeneration !== this.generation) {
                    created.close();
                    return;
                }
                this.instance = created;
                this.activeDelegate = targetDelegate;
                onReady?.();
            } catch (error) {
                if (myGeneration === this.generation) {
                    this.initPromise = undefined;
                    this.initDelegate = undefined;
                    onError?.(error);
                }
                throw error;
            }
        })();
        this.initPromise = promise;
        await promise;
    }

    /** 保持中のモデルを解放し、進行中の初期化も世代無効化により完了時破棄へ切り替える。 */
    dispose(): void {
        ++this.generation;
        this.instance?.close();
        this.instance = undefined;
        this.activeDelegate = undefined;
        this.initPromise = undefined;
        this.initDelegate = undefined;
    }
}
