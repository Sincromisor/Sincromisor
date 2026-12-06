/** 通常ページで共有する光源の色、強度、主光源の向き。 */
export type ConversationLighting = {
    keyColor: number;
    keyIntensity: number;
    direction: readonly [number, number, number];
    ambientColor: number;
    ambientIntensity: number;
};

const roomLight: ConversationLighting = {
    keyColor: 0xffedd3,
    keyIntensity: 1.7,
    direction: [-3, 4, 3],
    ambientColor: 0xeaf1ff,
    ambientIntensity: 1.1,
};

/** 表示名と保存用識別子を背景・照明・床影の組に対応付ける。 */
export const conversationScenes = [
    {
        id: "room",
        label: "室内・標準",
        background: "room",
        lighting: roomLight,
        contactShadow: true,
    },
    {
        id: "obs",
        label: "OBS用・背景透過",
        background: "transparent",
        lighting: roomLight,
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
