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
        label: "窓辺",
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

export type ConversationSceneId = (typeof conversationScenes)[number]["id"];

/** 選択から現在の描画設定を求める。DOMやレンダラーの状態には依存しない。 */
export function resolveConversationScene(id: unknown) {
    return conversationScenes.find((scene) => scene.id === id) ?? conversationScenes[0];
}

/** 既存の配信用スイッチを共通の選択に変換する。 */
export function sceneFromTransparency(transparent: boolean): ConversationSceneId {
    return transparent ? "obs" : "room";
}
