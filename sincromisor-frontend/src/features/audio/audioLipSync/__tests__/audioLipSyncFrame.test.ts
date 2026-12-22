import { expect, it } from "vitest";
import { toAudioLipSyncFrame } from "../audioLipSyncFrame";

it("母音を対応するVRM表情へ変換して音量で減衰する", () => {
    expect(toAudioLipSyncFrame({ A: 1, I: 0.5, U: 2, E: -1, O: 0.25 }, 0.5)).toEqual({
        aa: 0.5,
        ih: 0.25,
        ou: 0.5,
        ee: 0,
        oh: 0.125,
        volume: 0.5,
        speaking: true,
    });
});
it("無音とS優勢では口を閉じる", () => {
    expect(toAudioLipSyncFrame({ A: 1 }, 0.01).aa).toBe(0);
    expect(toAudioLipSyncFrame({ A: 1 }, 0.01).speaking).toBe(false);
    expect(toAudioLipSyncFrame({ A: 0.3, S: 0.7 }, 1).aa).toBe(0);
});
