import { lazy, type ReactElement, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { SincroVRMRoots } from "../bootstrap/sincroVrmInitializer";
import { getActiveSincroAppController } from "../controller/activeSincroAppController";
import { showBootstrapFailure } from "./bootstrapFailureView";
import { IndoorSceneContext } from "./indoorSceneContext";
import { SincroPageAppShell } from "./sincroPageAppShell";

/** 共通画面を直ちに配置し、ページ初期化は一度だけ、常設設定の読込は初回表示時に行う。 */
export function bootstrapSincroPageAppShell<TModule>(
    loadControlPanel: () => Promise<TModule>,
    renderControlPanel: (module: TModule) => ReactElement,
    initializePage: (roots: SincroVRMRoots) => void,
    indoorScene = false,
): void {
    const mountNode = document.getElementById("sincroPageRoot") ?? document.createElement("div");
    // 回復はページ再読込で行う。モジュールが再取得されても同じ領域へ二重起動しない。
    if (mountNode.dataset.sincroBootstrapStarted) return;
    mountNode.dataset.sincroBootstrapStarted = "true";
    mountNode.id = "sincroPageRoot";
    if (!mountNode.isConnected) document.body.append(mountNode);
    frontendLogger.diagnostics.start();
    let root: Root | undefined;
    let failed = false;
    let initializationAttempted = false;
    const reportError = (error: unknown) => {
        if (failed) return;
        failed = true;
        frontendLogger.error("Failed to bootstrap VRM page.", { error });
        // 同期的に開始を封じてから機器を終了する。Reactの後着配置通知もfailedで拒む。
        stopFailedApp();
        mountNode.inert = true;
        // Reactの描画・effect内で通知されても、処理中のルートを同期unmountしない。
        queueMicrotask(() => {
            try {
                root?.unmount();
            } catch (cleanupError) {
                frontendLogger.error("Failed to unmount VRM page.", { error: cleanupError });
            }
            showBootstrapFailure(mountNode);
        });
    };
    const onCharacterMounted = (roots: SincroVRMRoots) => {
        if (failed || initializationAttempted) return;
        // 通知再実行や同期失敗後にも、新しいアプリとシーンを重ねて作らない。
        initializationAttempted = true;
        try {
            initializePage(roots);
        } catch (error) {
            reportError(error);
        }
    };
    // lazyの型は起動ごとに固定する。画面側が最初に設定を開くまで読込関数を呼ばない。
    const ControlPanel = lazy(async () => {
        try {
            const module = await loadControlPanel();
            // 失敗後の遅延解決は描画も副作用も再開しない。
            return { default: () => (failed ? null : renderControlPanel(module)) };
        } catch (error) {
            reportError(error);
            return { default: () => null };
        }
    });
    try {
        root = createRoot(mountNode, { onUncaughtError: reportError });
        root.render(
            <IndoorSceneContext.Provider value={indoorScene}>
                <SincroPageAppShell
                    controlPanel={
                        <Suspense fallback={<p role="status">設定を読み込んでいます…</p>}>
                            <ControlPanel />
                        </Suspense>
                    }
                    onCharacterMounted={onCharacterMounted}
                />
            </IndoorSceneContext.Provider>,
        );
    } catch (error) {
        reportError(error);
    }
}

/** 解除を先行して待機中の開始を拒否し、解除の失敗時にも機器終了を試みる。 */
function stopFailedApp(): void {
    const app = getActiveSincroAppController();
    if (!app) return;
    try {
        app.releaseEventSubscriptions();
    } catch (error) {
        frontendLogger.error("Failed to release failed VRM app.", { error });
    }
    try {
        app.endExperience();
    } catch (error) {
        // 終了の失敗を記録しても、回復画面の表示は妨げない。
        frontendLogger.error("Failed to end failed VRM app.", { error });
    }
}
