import type { LookingGlassConfig } from "@lookingglass/webxr";
import { frontendLogger } from "../../shared/logging/appLogger";

/**
 * 表示中のキャンバスの視点操作を所有する。ライブラリの初回キャンバスには同じ操作の
 * リスナーが残るため、操作したイベントを捕捉して二重適用を防ぐ。終了時に登録を解く。
 */
export function bindLookingGlassInput(config: ViewConfig): () => void {
    const canvas = config.lkgCanvas;
    if (!canvas) return () => {};
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    canvas.addEventListener(
        "wheel",
        (event) => {
            event.stopImmediatePropagation();
            zoom(event, config);
        },
        { ...options, passive: false },
    );
    canvas.addEventListener(
        "mousemove",
        (event) => {
            if ((event.buttons & 3) === 0) return;
            event.stopImmediatePropagation();
            drag(event, config);
        },
        options,
    );
    canvas.addEventListener("contextmenu", (event) => event.preventDefault(), options);

    // ポップアップへの移動後にキーボード入力先を合わせる。
    const frame = requestAnimationFrame(() => {
        try {
            config.popup?.focus();
            canvas.style.pointerEvents = "auto";
            if (canvas.tabIndex < 0) canvas.tabIndex = 0;
            canvas.focus();
        } catch (error) {
            frontendLogger.warn("Failed to focus Looking Glass popup/canvas.", { error });
        }
    });
    return () => {
        cancelAnimationFrame(frame);
        controller.abort();
    };
}

type ViewConfig = typeof LookingGlassConfig;

function zoom(event: WheelEvent, config: ViewConfig): void {
    const zoomBase = 1.1;
    const current = Math.max(config.targetDiam ?? 1, 1e-6);
    const exponent = Math.log(current) / Math.log(zoomBase);
    config.targetDiam = Math.max(1e-4, zoomBase ** (exponent + event.deltaY * 0.01));
    event.preventDefault();
}

function drag(event: MouseEvent, config: ViewConfig): void {
    const dx = event.movementX;
    const dy = -event.movementY;
    const isPan =
        !!(event.buttons & 2) || (!!(event.buttons & 1) && (event.shiftKey || event.ctrlKey));
    if (isPan) {
        pan(config, dx, dy);
        return;
    }
    if (event.buttons & 1) {
        config.trackballX = (config.trackballX ?? 0) - dx * 0.01;
        config.trackballY = (config.trackballY ?? 0) - dy * 0.01;
    }
}

function pan(config: ViewConfig, dx: number, dy: number): void {
    const tx = config.trackballX ?? 0;
    const ty = config.trackballY ?? 0;
    const targetDiam = config.targetDiam ?? 1;
    const panX = -Math.cos(tx) * dx + Math.sin(tx) * Math.sin(ty) * dy;
    const panY = -Math.cos(ty) * dy;
    const panZ = Math.sin(tx) * dx + Math.cos(tx) * Math.sin(ty) * dy;
    config.targetX = (config.targetX ?? 0) + panX * targetDiam * 1e-3;
    config.targetY = (config.targetY ?? 0) + panY * targetDiam * 1e-3;
    config.targetZ = (config.targetZ ?? 0) + panZ * targetDiam * 1e-3;
}
