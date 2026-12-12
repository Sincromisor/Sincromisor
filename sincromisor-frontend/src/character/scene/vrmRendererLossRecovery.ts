import { frontendLogger } from "../../shared/logging/appLogger";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";

/** Three.js `WebGPURenderer.onDeviceLost` が通知する喪失情報。 */
export type RendererDeviceLossInfo = {
    api: "WebGL" | "WebGPU";
    message: string;
    reason: string | null;
    originalEvent: unknown;
};

/** シーンからアプリ・画面へ伝える描画デバイス喪失・復旧の状態変化。 */
export type VrmRendererLossState = {
    status: "recovering" | "restored" | "failed";
    backend: VrmRenderBackendKind;
    message?: string;
};

/** 喪失・復旧の監視対象となる描画器の最小契約。 */
export type LossObservableRenderer = {
    onDeviceLost?: (info: RendererDeviceLossInfo) => void;
    dispose?: () => void;
};

/** 既存の端末診断語彙（`browserDiagnostics.ts`）に合わせ、WebGL と WebGPU を区別する。 */
export function resolveLossDiagnosticEvent(
    backend: VrmRenderBackendKind,
    api?: string,
): "webgl" | "render" {
    const normalizedApi = api?.toLowerCase();
    if (normalizedApi === "webgpu") return "render";
    if (normalizedApi === "webgl") return "webgl";
    return backend === "webgpu" ? "render" : "webgl";
}

/** 描画デバイス喪失・復旧状態から起動ダイアログ向けの日本語案内文を組み立てる。 */
export function formatVrmRendererLossStatus(state: VrmRendererLossState): string {
    if (state.status === "recovering") return "キャラクター描画を復旧しています";
    if (state.status === "restored") return "選択したモデルを表示中";
    const detail = state.message ? `（${state.message}）` : "";
    return `キャラクター描画が停止しました${detail}。「開始」で描画だけを再試行できます`;
}

type LossControllerDeps<TRenderer extends LossObservableRenderer> = {
    teardownLostRenderer: () => Promise<void>;
    createReplacementRenderer: () => Promise<{
        renderer: TRenderer;
        backend: VrmRenderBackendKind;
    }>;
    adoptRecoveredRenderer: (renderer: TRenderer, backend: VrmRenderBackendKind) => Promise<void>;
    onStateChange?: (state: VrmRendererLossState) => void;
};

/**
 * 稼働中 `WebGPURenderer` のデバイス／コンテキスト喪失を監視し、
 * 意図的破棄・旧世代からの後着通知を除外したうえで単一フライトの再構築と明示再試行を調停する。
 */
export class VrmRendererLossController<TRenderer extends LossObservableRenderer> {
    private rendererGeneration = 0;
    private recoveryGeneration = 0;
    private state: "idle" | "recovering" | "failed" = "idle";
    private activeDiagnosticEvent?: "webgl" | "render";
    private lastBackend: VrmRenderBackendKind = "unknown";
    private inFlightRecovery?: Promise<boolean>;
    private disposed = false;

    constructor(private readonly deps: LossControllerDeps<TRenderer>) {}

    /** 現在、喪失後の自動復旧に失敗して明示再試行を待っているかを返す。 */
    needsRecovery(): boolean {
        return !this.disposed && this.state === "failed";
    }

    /** 復旧処理が進行中かを返す。 */
    isRecovering(): boolean {
        return !this.disposed && this.state === "recovering";
    }

    /** 新しく採用した描画器へ喪失コールバックを接続し、破棄時の解除関数を返す。 */
    bindRenderer(renderer: TRenderer, backend: VrmRenderBackendKind): () => void {
        const generation = ++this.rendererGeneration;
        this.lastBackend = backend;
        const onDeviceLost = (info: RendererDeviceLossInfo): void => {
            if (this.disposed || generation !== this.rendererGeneration) return;
            if (info?.reason === "destroyed") return;
            void this.handleUnexpectedLoss(generation, backend, info);
        };
        renderer.onDeviceLost = onDeviceLost;
        return () => {
            if (renderer.onDeviceLost === onDeviceLost) {
                renderer.onDeviceLost = () => {};
            }
            if (generation === this.rendererGeneration) {
                this.rendererGeneration += 1;
            }
        };
    }

    /** 自動復旧に失敗した状態から、描画器だけの再準備を明示的に再試行する。 */
    retryRecovery(): Promise<boolean> {
        if (this.disposed) return Promise.resolve(false);
        if (this.inFlightRecovery) return this.inFlightRecovery;
        if (this.state !== "failed") return Promise.resolve(true);
        return this.startRecovery(this.lastBackend, "explicit retry");
    }

    /** 意図的破棄。以降の喪失通知と再構築中の候補描画器をすべて無効化する。 */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.rendererGeneration += 1;
        this.recoveryGeneration += 1;
        this.inFlightRecovery = undefined;
    }

    private handleUnexpectedLoss(
        generation: number,
        backend: VrmRenderBackendKind,
        info: RendererDeviceLossInfo,
    ): Promise<boolean> {
        // 喪失した描画器から続けて通知が来ても二重起動しないよう、即座に世代を進める。
        if (generation === this.rendererGeneration) {
            this.rendererGeneration += 1;
        }
        const event = resolveLossDiagnosticEvent(backend, info?.api);
        if (this.activeDiagnosticEvent !== event) {
            this.activeDiagnosticEvent = event;
            frontendLogger.diagnostic(event, "lost");
        }
        frontendLogger.warn("VRM renderer device lost.", {
            backend,
            api: info?.api,
            reason: info?.reason,
            message: info?.message,
        });
        return this.startRecovery(backend, info?.message);
    }

    private startRecovery(backend: VrmRenderBackendKind, message?: string): Promise<boolean> {
        const recoveryGen = ++this.recoveryGeneration;
        this.state = "recovering";
        this.lastBackend = backend;
        this.deps.onStateChange?.({ status: "recovering", backend, message });

        const task = this.executeRecoveryAttempt(recoveryGen, backend);
        this.inFlightRecovery = task;
        void task.finally(() => {
            if (this.inFlightRecovery === task) {
                this.inFlightRecovery = undefined;
            }
        });
        return task;
    }

    private isActiveRecovery(recoveryGen: number): boolean {
        return !this.disposed && recoveryGen === this.recoveryGeneration;
    }

    private async executeRecoveryAttempt(
        recoveryGen: number,
        backend: VrmRenderBackendKind,
    ): Promise<boolean> {
        let candidate: TRenderer | undefined;
        try {
            await this.deps.teardownLostRenderer();
            if (!this.isActiveRecovery(recoveryGen)) return false;
            const initialized = await this.deps.createReplacementRenderer();
            candidate = initialized.renderer;
            if (!this.isActiveRecovery(recoveryGen)) {
                candidate.dispose?.();
                return false;
            }
            // 所有権を採用処理へ移し、採用中の失敗時は呼び出し側で一括解放させる（二重破棄を防ぐ）。
            const adopted = candidate;
            candidate = undefined;
            await this.deps.adoptRecoveredRenderer(adopted, initialized.backend);
            if (!this.isActiveRecovery(recoveryGen)) return false;

            // 実際の再描画が再開された後でのみ restored 診断を記録する。
            const diagnosticEvent =
                this.activeDiagnosticEvent ?? resolveLossDiagnosticEvent(initialized.backend);
            this.activeDiagnosticEvent = undefined;
            this.state = "idle";
            this.lastBackend = initialized.backend;
            frontendLogger.diagnostic(diagnosticEvent, "restored");
            this.deps.onStateChange?.({ status: "restored", backend: initialized.backend });
            return true;
        } catch (error) {
            candidate?.dispose?.();
            if (!this.isActiveRecovery(recoveryGen)) return false;
            return this.recordRecoveryFailure(backend, error);
        }
    }

    private recordRecoveryFailure(backend: VrmRenderBackendKind, error: unknown): false {
        const failureMessage =
            error instanceof Error && error.message.trim().length > 0
                ? error.message
                : "Renderer recovery failed";
        this.state = "failed";
        frontendLogger.error("Failed to recover VRM renderer after device loss.", {
            backend,
            error,
        });
        this.deps.onStateChange?.({ status: "failed", backend, message: failureMessage });
        return false;
    }
}
