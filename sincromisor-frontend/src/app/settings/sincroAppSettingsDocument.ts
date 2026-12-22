/** ページ別の保存文書を検証し、通常・診断設定の編集差分を合成する。 */

import { z } from "zod";
import { savedSceneId, sceneFromTransparency } from "../../character/scene/conversationScenes";
import { VRM_RENDER_QUALITY_PRESETS } from "../../character/scene/vrmAdaptiveQualityTiers";
import { windowQualityModes, windowWeatherTypes } from "../../character/scene/windowEnvironment";
import { MEDIA_PIPE_DELEGATE_PREFERENCES } from "../../features/gaze/trackingRuntime/mediaPipeDelegate";
import { DEFAULT_FILTER_PROFILE } from "../../features/media/userMedia/userMediaAudioProfiles";
import {
    translateDirectionSchema,
    translateVoicePresetSchema,
} from "../../features/translate/translateTypes";
import {
    type SincroAppNumericSettingKey,
    sincroAppNumericSettingConstraints,
} from "./sincroAppSettingsDefaults";
import { type SincroAudioTuning, sincroAudioTuningSchema } from "./sincroAudioTuningSchema";
import { sincroGazeTuningSchema, sincroPoseTuningSchema } from "./sincroTrackingTuningSchema";

// 項目ごとに不正値を捨て、残りの利用者設定を活用する。刻みは入力用であり保存値は丸めない。
const flag = z.boolean().optional().catch(undefined);
function numeric(key: SincroAppNumericSettingKey) {
    const { min, max, step } = sincroAppNumericSettingConstraints[key];
    const schema = z.number().min(min).max(max);
    return (step === 1 ? schema.int() : schema).optional().catch(undefined);
}
/** 利用者が保存できる通常設定。機器IDのnullはブラウザー既定への復帰を表す。 */
export const settingsSchema = z.object({
    talkMode: z
        .enum(["chat", "sincro", "translate", "echo", "playback"])
        .optional()
        .catch(undefined),
    translateDirection: translateDirectionSchema.optional().catch(undefined),
    translateVoicePreset: translateVoicePresetSchema.optional().catch(undefined),
    titleText: z.string().optional().catch(undefined),
    audioInputDeviceId: z.string().nullable().optional().catch(undefined),
    videoInputDeviceId: z.string().nullable().optional().catch(undefined),
    sceneId: z.unknown().transform(savedSceneId).optional(),
    windowMonth: z
        .union([z.literal("live"), z.int().min(1).max(12)])
        .optional()
        .catch(undefined),
    windowHour: z
        .union([z.literal("live"), z.int().min(0).max(23)])
        .optional()
        .catch(undefined),
    windowQuality: z.enum(windowQualityModes).optional().catch(undefined),
    windowWeather: z.enum(windowWeatherTypes).optional().catch(undefined),
    enableCharacter: flag,
    enableCharacterGaze: flag,
    enableSincroPoseTracking: flag,
    forceSincroPoseTracking: flag,
    mediaPipeDelegate: z.enum(MEDIA_PIPE_DELEGATE_PREFERENCES).optional().catch(undefined),
    vrmQualityMode: z.enum(VRM_RENDER_QUALITY_PRESETS).optional().catch(undefined),
    enableAutoMute: flag,
    enableNoiseSuppression: flag,
    enableEchoCancellation: flag,
    enableAutoGainControl: flag,
    enableVadGate: flag,
    enableVenueNoiseMode: flag,
    characterMotionScale: numeric("characterMotionScale"),
    sincroPoseRetargetScale: numeric("sincroPoseRetargetScale"),
    characterEyeTrackingScale: numeric("characterEyeTrackingScale"),
    lgTileHeight: numeric("lgTileHeight"),
    lgNumViews: numeric("lgNumViews"),
    lgTargetY: numeric("lgTargetY"),
    lgTargetZ: numeric("lgTargetZ"),
    lgTargetDiam: numeric("lgTargetDiam"),
    lgDepthiness: numeric("lgDepthiness"),
    lgFovyDeg: numeric("lgFovyDeg"),
});
/** 旧版と壊れた調整値を起動時に判定する保存形式。 */
export const documentSchema = z.object({
    version: z.literal(1),
    // 読み取り時だけ旧スイッチを変換する。部分保存では未編集の選択を上書きしない。
    settings: settingsSchema
        .extend({ transparentBackground: flag })
        .transform(({ transparentBackground, ...settings }) =>
            settings.sceneId === undefined && transparentBackground !== undefined
                ? { ...settings, sceneId: sceneFromTransparency(transparentBackground) }
                : settings,
        ),
    audio: sincroAudioTuningSchema.optional().catch(undefined),
    gaze: sincroGazeTuningSchema.optional().catch(undefined),
    pose: sincroPoseTuningSchema.optional().catch(undefined),
});

/** 形式の検証を通った、復元または保存に使う文書。 */
export type SettingsDocument = z.infer<typeof documentSchema>;
/** 操作した視線項目を検証し、未指定の項目は合成先へ委ねる。 */
export const gazePatchSchema = sincroGazeTuningSchema.partial();
/** フィルターと学習VADの一部分だけを更新できる音声設定の編集値。 */
export type AudioTuningChanges = Omit<SincroAudioTuning, "filterConfig" | "learnedVadTuning"> & {
    filterConfig?: Partial<NonNullable<SincroAudioTuning["filterConfig"]>>;
    learnedVadTuning?: Partial<NonNullable<SincroAudioTuning["learnedVadTuning"]>>;
};
/** ロック待ちと再試行の間に保持する編集値。 */
export type SettingsChanges = {
    settings?: SettingsDocument["settings"];
    audio?: AudioTuningChanges;
    gaze?: z.infer<typeof gazePatchSchema>;
    pose?: NonNullable<SettingsDocument["pose"]>;
};

/** 音声の編集項目だけを重ねる。フィルター解除後の部分入力は既定値から始める。 */
function mergeAudioChanges(
    base: AudioTuningChanges | undefined,
    edit: AudioTuningChanges | undefined,
): AudioTuningChanges | undefined {
    if (!edit) return base;
    const merged = { ...base, ...edit };
    if (edit.filterConfig && base && "filterConfig" in base) {
        const defaults = sincroAudioTuningSchema.shape.filterConfig.parse(DEFAULT_FILTER_PROFILE);
        merged.filterConfig = { ...(base.filterConfig ?? defaults), ...edit.filterConfig };
    }
    if (edit.learnedVadTuning && base?.learnedVadTuning) {
        merged.learnedVadTuning = { ...base.learnedVadTuning, ...edit.learnedVadTuning };
    }
    return merged;
}

/** 未保存の差分を合成する。明示したundefinedは設定解除としてJSON保存時に消える。 */
export function mergeSettingsChanges(
    base: SettingsChanges,
    edit: SettingsChanges,
): SettingsChanges {
    return {
        settings: edit.settings ? { ...base.settings, ...edit.settings } : base.settings,
        audio: mergeAudioChanges(base.audio, edit.audio),
        gaze: edit.gaze ? { ...base.gaze, ...edit.gaze } : base.gaze,
        pose: edit.pose ? { ...base.pose, ...edit.pose } : base.pose,
    };
}

/** 保存時の全体文書へ合成する。視線の未指定値は保存済み値またはその既定値を使う。 */
export function applySettingsChanges(
    document: SettingsDocument,
    edit: SettingsChanges,
): SettingsDocument {
    const { settings, audio, gaze, pose } = mergeSettingsChanges(document, edit);
    return {
        audio: audio === undefined ? undefined : sincroAudioTuningSchema.parse(audio),
        pose,
        version: 1,
        settings: settings ?? {},
        gaze: gaze === undefined ? undefined : sincroGazeTuningSchema.parse(gaze),
    };
}
