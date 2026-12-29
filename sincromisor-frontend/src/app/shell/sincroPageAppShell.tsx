import {
    type ReactElement,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import { resolveConversationScene } from "../../character/scene/conversationScenes";
import { refreshLocalLibrary } from "../../character/scene/packages/localLibrary";
import { loadSceneCatalog } from "../../character/scene/packages/sceneCatalog";
import {
    missingPackage,
    registeredPackages,
    subscribePackages,
} from "../../character/scene/packages/sceneRegistry";
import { AuthHeaderBar } from "../../features/auth/react/authHeaderBar";
import {
    shouldRenderStartupDialog,
    type TalkAuthGateState,
} from "../../features/auth/talkAuthGuard";
import { ChatAnnouncer } from "../../features/conversation/chat/react/chatAnnouncer";
import { ConversationHistoryView } from "../../features/conversation/chat/react/conversationHistoryView";
import { SincroChatView } from "../../features/conversation/chat/react/sincroChatView";
import { useSystemIconUrl } from "../../features/conversation/chat/react/useChatSnapshot";
import { TranslateStatus } from "../../features/conversation/talk/translateStatus";
import { SincroTelopView } from "../../features/conversation/telop/react/sincroTelopView";
import { DebugConsole } from "../../features/debug/react/debugConsole";
import { RightToolMenu } from "../../features/debug/react/rightToolMenu";
import { ConfigurationDialog } from "../../features/dialog/react/configurationDialog";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { SincroVRMRoots } from "../bootstrap/sincroVrmInitializer";
import {
    hideRightToolDebugPanel,
    hideRightToolHistoryPanel,
    hideRightToolSettingsPanel,
    useRightToolPanelState,
} from "../react/useRightToolPanelState";
import { useSincroAppControllerSettingsState } from "../react/useSincroAppControllerSettingsState";
import { IndoorSceneContext } from "./indoorSceneContext";
import { RightToolFrame } from "./react/overlay/rightToolFrame";
import { SceneBackdrop } from "./sceneBackdrop";

type SincroPageAppShellProps = {
    indoorScene: boolean;
    controlPanel: ReactElement;
    onCharacterMounted: (roots: SincroVRMRoots) => void;
};

/** 共通画面と制御処理が保持するDOMを配置し、設定内容は最初に開いてから保持する。 */
export function SincroPageAppShell({
    controlPanel,
    onCharacterMounted,
    indoorScene,
}: SincroPageAppShellProps) {
    const { settings, currentController } = useSincroAppControllerSettingsState();
    useEffect(() => {
        if (!indoorScene) return;
        const controller = new AbortController();
        void loadSceneCatalog(controller.signal);
        // 個人保存が使えない場合も、組み込みと配布背景を選択できる。
        void refreshLocalLibrary().catch((error) =>
            frontendLogger.warn("個人背景の一覧を読み込めません。", { error }),
        );
        return () => controller.abort();
    }, [indoorScene]);
    const entries = useSyncExternalStore(subscribePackages, registeredPackages);
    useEffect(() => {
        if (indoorScene && !entries.has(settings.sceneId) && missingPackage(settings.sceneId))
            currentController?.applySettings({ sceneId: "room" });
    }, [currentController, indoorScene, entries, settings.sceneId]);
    const scene = resolveConversationScene(settings.sceneId);
    const rightToolState = useRightToolPanelState();
    const [authGateState, setAuthGateState] = useState<TalkAuthGateState>("checking");

    return (
        <IndoorSceneContext.Provider value={indoorScene}>
            {shouldRenderStartupDialog(authGateState) ? <ConfigurationDialog /> : null}
            <div
                id="sincroBody"
                data-background={indoorScene ? scene.background : undefined}
                className="sincroPageShell sincroPageShell--modern"
            >
                <SincroShellHeader onAuthGateChange={setAuthGateState} />
                <SincroVideoPlaceholders />
                <ChatAnnouncer />
                <SincroChatRegion hidden={rightToolState.activePanel === "history"} />
                <SincroCharacterRegion onMounted={onCharacterMounted} />
                <div id="sincroBackgroundContainer">
                    <div id="sincroBackgroundBox">
                        {indoorScene && <SceneBackdrop scene={scene} settings={settings} />}
                    </div>
                </div>
                <SincroFooterRegion />
                <SincroRightToolFrames
                    activePanel={rightToolState.activePanel}
                    controlPanel={controlPanel}
                />
                <SincroPopRegion />
            </div>
        </IndoorSceneContext.Provider>
    );
}

// チャットと同じ顔アイコン、題名、右上メニューを描画し、下端をパネル・重要通知の配置へ共有する。
function SincroShellHeader({
    onAuthGateChange,
}: {
    onAuthGateChange: (state: TalkAuthGateState) => void;
}) {
    const { settings } = useSincroAppControllerSettingsState();
    const iconUrl = useSystemIconUrl();
    const headerRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const node = headerRef.current;
        // 重要通知は本文の兄弟にも配置されるため、計測値を文書全体へ公開する。
        const root = node?.ownerDocument.documentElement;
        if (!node || !root) return;
        // 文字拡大・狭幅の折り返し後も、パネル操作を常設ヘッダーの下へ配置する。
        const measure = () =>
            root.style.setProperty(
                "--sincro-chrome-bottom",
                `${Math.max(node.getBoundingClientRect().bottom, ...[...node.children].map((child) => child.getBoundingClientRect().bottom)) + 8}px`,
            );
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        for (const child of node.children) observer.observe(child);
        measure();
        return () => {
            observer.disconnect();
            root.style.removeProperty("--sincro-chrome-bottom");
        };
    }, []);
    return (
        <div id="sincroHeaderContainer" ref={headerRef}>
            <div id="sincroHeaderBox">
                {settings.titleText.trim() !== "" && (
                    <div id="sincroHeaderBox__brand">
                        <div className="headerIconBox">
                            <img className="headerIconBox__icon" src={iconUrl} alt="" />
                        </div>
                        <div id="sincroHeaderBox__textGroup">
                            <div id="sincroHeaderBox__text">{settings.titleText}</div>
                        </div>
                    </div>
                )}
                <div id="sincroHeaderBox__toolChrome">
                    <AuthHeaderBar onAuthGateChange={onAuthGateChange} />
                    <TranslateStatus />
                    <div id="sincroDebugMenuRoot">
                        <RightToolMenu />
                    </div>
                </div>
            </div>
        </div>
    );
}

function SincroVideoPlaceholders() {
    return (
        <div id="sincroVideoContainer">
            <div id="sincroVideoBox1">Video1です。 1600x900</div>
            <div id="sincroVideoBox2">Video2です。 1600x900</div>
        </div>
    );
}

function SincroChatRegion({ hidden }: { hidden: boolean }) {
    return (
        <div id="sincroChatContainer" hidden={hidden}>
            <div id="sincroChatBox">
                <SincroChatView />
            </div>
        </div>
    );
}

// 同じコミットで全パネルの配置が終わった後、2つの参照をページ初期化へ渡す。
function SincroCharacterRegion({ onMounted }: { onMounted: (roots: SincroVRMRoots) => void }) {
    const canvasRoot = useRef<HTMLDivElement>(null);
    const characterControlLayer = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (canvasRoot.current && characterControlLayer.current) {
            onMounted({
                canvasRoot: canvasRoot.current,
                characterControlLayer: characterControlLayer.current,
            });
        }
    }, [onMounted]);
    return (
        <div id="sincroCharacterContainer">
            <div id="sincroCharacterBox" ref={canvasRoot}>
                <canvas id="sincroCharacterBox__canvas"></canvas>
                <div
                    id="sincroCharacterControlLayer"
                    ref={characterControlLayer}
                    aria-hidden="true"
                ></div>
            </div>
        </div>
    );
}

function SincroFooterRegion() {
    return (
        <div id="sincroFooterContainer">
            <div id="sincroFooterBox">
                <SincroTelopView />
            </div>
        </div>
    );
}

type SincroRightToolFramesProps = {
    activePanel: ReturnType<typeof useRightToolPanelState>["activePanel"];
    controlPanel: ReactElement;
};

// 枠と診断の常設DOMを先に配置し、設定の内容は初回表示後に保持する。
function SincroRightToolFrames({ activePanel, controlPanel }: SincroRightToolFramesProps) {
    const [settingsOpened, setSettingsOpened] = useState(false);
    useEffect(() => {
        if (activePanel === "settings") setSettingsOpened(true);
    }, [activePanel]);
    // 初回は開いた描画で読込を開始し、その後は閉じても同じ設定画面を保持する。
    const mountSettings = settingsOpened || activePanel === "settings";
    return (
        <>
            <RightToolFrame
                id="sincroHistoryPanelContainer"
                isOpen={activePanel === "history"}
                title="会話履歴"
                onClose={hideRightToolHistoryPanel}
                variant="history"
            >
                <ConversationHistoryView isVisible={activePanel === "history"} />
            </RightToolFrame>
            <RightToolFrame
                id="sincroDebugConsoleContainer"
                isOpen={activePanel === "debug"}
                title="開発者ツール"
                ariaLabel="開発者ツール"
                onClose={hideRightToolDebugPanel}
                variant="debug"
            >
                <DebugConsole isVisible={activePanel === "debug"} />
            </RightToolFrame>
            <RightToolFrame
                id="sincroReactSettingsPanelContainer"
                isOpen={activePanel === "settings"}
                title="基本設定"
                ariaLabel="基本設定"
                onClose={hideRightToolSettingsPanel}
                variant="settings"
            >
                <div id="reactSettingsPanel">
                    <div id="sincroReactSettingsPanelRoot">{mountSettings && controlPanel}</div>
                </div>
            </RightToolFrame>
        </>
    );
}

function SincroPopRegion() {
    return (
        <div id="sincroPopContainer">
            <div id="sincroPopBox"></div>
        </div>
    );
}
