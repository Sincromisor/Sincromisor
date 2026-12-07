import windowManifest from "../../../public/images/scenes/scene.json";
import { parseScenePackage } from "./packages/scenePackage";
import { type PackageKey, packageKey, parsePackageKey } from "./packages/scenePackageKey";
import { type RegisteredPackage, registeredPackages, staticAssets } from "./packages/sceneRegistry";

/** 通常ページで共有する光源の色、強度、主光源の向き。 */
export type ConversationLighting = {
    keyColor: number;
    keyIntensity: number;
    direction: readonly [number, number, number];
    ambientColor: number;
    ambientIntensity: number;
    hemisphere?: { sky: number; ground: number; intensity: number };
};

const roomLight: ConversationLighting = {
    keyColor: 0xffedd3,
    keyIntensity: 1.7,
    direction: [-3, 4, 3],
    ambientColor: 0xeaf1ff,
    ambientIntensity: 1.1,
};

const room = {
    background: "room",
    lighting: roomLight,
    contactShadow: true,
    upperBodyShadows: false,
    faceToonyScale: 1,
} as const;
const lowAmbient = { ...roomLight, ambientIntensity: 0.65 };

const builtinWindow: RegisteredPackage = {
    manifest: parseScenePackage(windowManifest),
    open: () => staticAssets("/images/scenes/"),
};

/** 表示名と保存用識別子を背景・照明・床影の組に対応付ける。 */
export const conversationScenes = [
    { ...room, id: "room", label: "室内・標準" },
    { ...room, id: "room-low", label: "室内・環境光を弱める", lighting: lowAmbient },
    {
        ...room,
        id: "room-hemisphere",
        label: "室内・半球光",
        lighting: {
            ...roomLight,
            ambientIntensity: 0.15,
            hemisphere: { sky: 0xf0f6ff, ground: 0xdfbba2, intensity: 0.5 },
        },
    },
    {
        ...room,
        id: "room-shadow",
        label: "室内・上半身に落ち影",
        lighting: lowAmbient,
        upperBodyShadows: true,
    },
    {
        ...room,
        id: "window",
        label: builtinWindow.manifest.label,
        package: builtinWindow,
        background: "window",
        contactShadow: false,
        faceToonyScale: 0.4,
        lighting: {
            keyColor: 0xffdfb5,
            keyIntensity: 2.05,
            direction: [-3, 1.9, 2.2],
            ambientColor: 0xfff1eb,
            ambientIntensity: 0.74,
            hemisphere: { sky: 0xe1efff, ground: 0xe2b39a, intensity: 0.54 },
        },
    },
    {
        ...room,
        id: "obs",
        label: "OBS用・背景透過",
        background: "transparent",
        contactShadow: false,
    },
] as const;

type BuiltinId = (typeof conversationScenes)[number]["id"];
/** ページの設定へ保存する、組み込みまたは配布元付きの識別子。 */
export type ConversationSceneId = BuiltinId | PackageKey;
/** 表示中の背景・照明・影を同時に切り替えるための解決済み定義。 */
export type ConversationScene = {
    id: ConversationSceneId;
    label: string;
    background: "room" | "window" | "transparent" | "image";
    lighting: ConversationLighting;
    contactShadow: boolean;
    upperBodyShadows: boolean;
    faceToonyScale: number;
    package?: RegisteredPackage;
};

/** 配布元をまだ読み込んでいない保存IDも復元できるよう、形式と存在確認を分離する。 */
export function savedSceneId(id: unknown): ConversationSceneId {
    const key = parsePackageKey(id);
    if (key) return packageKey(key.source, key.id);
    return conversationScenes.find((scene) => scene.id === id)?.id ?? "room";
}

const resolved = new WeakMap<RegisteredPackage, ConversationScene>();
/** 同じ定義を再利用して、設定と素材の更新時だけ描画を切り替える。 */
export function resolveConversationScene(id: unknown): ConversationScene {
    const key = savedSceneId(id);
    const pkg = registeredPackages().get(key);
    if (!pkg) return conversationScenes.find((scene) => scene.id === key) ?? conversationScenes[0];
    const cached = resolved.get(pkg);
    if (cached && cached.id === key) return cached;
    const window = pkg.manifest.art.kind === "window";
    const scene: ConversationScene = {
        ...room,
        id: key,
        label: pkg.manifest.label,
        background: pkg.manifest.art.kind,
        lighting: pkg.manifest.lighting === "room-low" ? lowAmbient : roomLight,
        contactShadow: false,
        faceToonyScale: window ? 0.4 : 1,
        package: pkg,
    };
    resolved.set(pkg, scene);
    return scene;
}

/** 既存の配信用スイッチを共通の選択に変換する。 */
export function sceneFromTransparency(transparent: boolean): ConversationSceneId {
    return transparent ? "obs" : "room";
}
