import { expect, it } from "vitest";
import { DebugConsoleAudioControls } from "../debugConsoleAudioControls";
import { createDefaultSnapshot } from "../debugConsoleSnapshot";

it("音声処理が受理した値だけを診断表示に反映する", () => {
    let snapshot = createDefaultSnapshot();
    const controls = new DebugConsoleAudioControls({
        readSnapshot: () => snapshot,
        updateSnapshot: (update) => {
            snapshot = update(snapshot);
        },
        emitEvent: () => {},
    });
    const original = snapshot.audio.filterConfig;
    const requested = { highpassHz: 280 };
    controls.applyLocalAudioFilterConfig(requested);
    expect(snapshot.audio.filterConfig).toEqual(original);
    controls.setLocalAudioFilterChangeCallback((config) => {
        expect(snapshot.audio.filterConfig).toEqual(original);
        expect(config).toEqual(requested);
        controls.setLocalAudioFilterConfig({ ...original, highpassHz: 200 });
    });
    controls.applyLocalAudioFilterConfig(requested);
    expect(snapshot.audio.filterConfig.highpassHz).toBe(200);
});
