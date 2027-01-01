import { frontendLogger } from "../../shared/logging/appLogger";
import { parseSincroRTCConfig, type SincroRTCConfig } from "./rtcBoundarySchema";

export type { IceServerConfig, SincroRTCConfig } from "./rtcBoundarySchema";

/** 起動前の表示と接続開始で取得中の要求を共有し、完了済みの古い設定で新規接続しない。 */
export class SincroRTCConfigManager {
    private loading?: Promise<SincroRTCConfig>;
    private readonly listeners = new Set<() => void>();
    // 未取得・取得失敗・取得済みを区別し、利用者の選択やその保存値とは独立して保持する。
    private modes: SincroRTCConfig["conversationModes"] | "failed" | undefined;
    // 利用者操作中の事前準備に限って直近の成功値を使う。
    private lipSyncSource: SincroRTCConfig["lipSyncSource"];
    readonly getLipSyncSource = () => this.lipSyncSource;
    private authMode: SincroRTCConfig["authMode"] | undefined;

    /** 同じページの設定画面へ、最後に取得した会話モードを通知する。 */
    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    /** Reactは同じ取得結果を再描画の間も同じ参照で読む。 */
    readonly getModes = () => this.modes;

    /** 最後に取得した認証動作モードを返す。未取得時はundefined。 */
    readonly getAuthMode = () => this.authMode;

    /** 新しい操作では配置を再取得する。同時に待つ画面と接続には同じ結果を返す。 */
    getConfig(): Promise<SincroRTCConfig> {
        this.loading ??= this.getServers()
            .then(
                (config) => {
                    this.modes = config.conversationModes;
                    this.lipSyncSource = config.lipSyncSource;
                    this.authMode = config.authMode;
                    return config;
                },
                (error: unknown) => {
                    this.modes = "failed";
                    frontendLogger.error("Failed to fetch RTC config.", { error });
                    throw error;
                },
            )
            .finally(() => {
                this.loading = undefined;
                for (const listener of this.listeners) listener();
            });
        return this.loading;
    }

    /** 本文まで10秒で取得し、ブラウザーのキャッシュに残る以前の配置を使わない。 */
    private async getServers(): Promise<SincroRTCConfig> {
        const response = await fetch("/api/v1/RTCSignalingServer/config.json", {
            credentials: "same-origin",
            signal: AbortSignal.timeout(10_000),
            cache: "no-store",
        });
        if (!response.ok) throw new Error(`Failed to fetch RTC config: ${response.status}`);
        const configJson: unknown = await response.json();
        return parseSincroRTCConfig(configJson);
    }
}

/** 初回表示から接続し直すまで、同じページ内で配置の取得状態を共有する。 */
export const rtcConfigManager = new SincroRTCConfigManager();
