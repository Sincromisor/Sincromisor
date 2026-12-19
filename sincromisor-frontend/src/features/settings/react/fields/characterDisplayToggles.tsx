import { useId } from "react";
import { sincroAppNumericSettingConstraints } from "../../../../app/settings/sincroAppSettingsDefaults";
import { normalizeVrmRenderQualityPreset } from "../../../../character/scene/vrmAdaptiveQualityTiers";
import {
    SettingsFieldStack,
    SettingsHint,
    SettingsRange,
    SettingsSelect,
    SettingsToggle,
    SettingsToggleGrid,
} from "../primitives/settingsPrimitives";
import type { ToggleGroupProps } from "./settingsFieldTypes";
import { settingHelp } from "./settingsHelp";

type CharacterDisplayTogglesProps = ToggleGroupProps & {
    uiHints: {
        enableCharacterReason?: string;
        enableCharacterGazeReason?: string;
        enableAutoMuteReason?: string;
    };
};
/** 3D表示と会話時の動作量を既存モデルへ適用する。保存値はrangeで丸めない。 */
export function CharacterDisplayToggles({
    settings,
    uiState,
    uiHints,
    onApplySettings,
    gridDensity = "regular",
    toggleDensity = "regular",
}: CharacterDisplayTogglesProps) {
    const qualityId = useId();
    const qualityHintId = useId();
    return (
        <SettingsFieldStack>
            <SettingsToggleGrid density={gridDensity}>
                <SettingsToggle
                    density={toggleDensity}
                    label="3Dキャラクターを表示"
                    disabledReason={uiHints.enableCharacterReason}
                    checked={!!settings.enableCharacter}
                    disabled={uiState.enableCharacterDisabled}
                    onChange={(checked) => onApplySettings({ enableCharacter: checked })}
                />
            </SettingsToggleGrid>
            <div className="settingsPrimitiveFieldStack">
                <label htmlFor={qualityId}>3D 描画負荷</label>
                <SettingsSelect
                    id={qualityId}
                    aria-describedby={qualityHintId}
                    disabled={!settings.enableCharacter}
                    value={settings.vrmQualityMode}
                    onChange={(event) =>
                        onApplySettings({
                            vrmQualityMode: normalizeVrmRenderQualityPreset(
                                event.currentTarget.value,
                            ),
                        })
                    }
                >
                    <option value="auto">自動（標準・負荷に応じて調整）</option>
                    <option value="low-gpu">
                        省 GPU（30 fps 上限・低解像度・影と一部輪郭を省略）
                    </option>
                </SettingsSelect>
                <SettingsHint id={qualityHintId}>
                    {settings.enableCharacter
                        ? "変更はすぐ反映します。OBS 出力では常に標準品質を維持し、VR・Looking Glass 提示中は 30 fps 制限を適用しません。"
                        : "3Dキャラクター表示をオンにすると選択できます。"}
                </SettingsHint>
            </div>
            <SettingsRange
                label="会話中の上半身の動き"
                disabledReason="3Dキャラクター表示をオンにすると調整できます。"
                help={settingHelp.characterMotionScale}
                {...sincroAppNumericSettingConstraints.characterMotionScale}
                step="any"
                value={settings.characterMotionScale}
                valueLabel={`${Number((settings.characterMotionScale * 100).toFixed(10))}%`}
                disabled={!settings.enableCharacter}
                onChange={(value) => onApplySettings({ characterMotionScale: value })}
            />

            {uiHints.enableCharacterReason && !uiState.enableCharacterDisabled ? (
                <SettingsHint>{uiHints.enableCharacterReason}</SettingsHint>
            ) : null}
        </SettingsFieldStack>
    );
}
