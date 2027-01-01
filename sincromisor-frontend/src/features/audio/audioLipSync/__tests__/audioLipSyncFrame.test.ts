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
it("ヒステリシスで閾値付近の微小雑音による発話状態のちらつきを抑える", () => {
    const started = toAudioLipSyncFrame({ A: 1 }, 0.07, { wasSpeaking: false });
    expect(started.speaking).toBe(true);
    expect(started.aa).toBe(0.07);

    const held = toAudioLipSyncFrame({ A: 1 }, 0.04, { wasSpeaking: started.speaking });
    expect(held.speaking).toBe(true);
    expect(held.aa).toBe(0.04);

    const stopped = toAudioLipSyncFrame({ A: 1 }, 0.025, { wasSpeaking: held.speaking });
    expect(stopped.speaking).toBe(false);
    expect(stopped.aa).toBe(0);

    const suppressed = toAudioLipSyncFrame({ A: 1 }, 0.04, { wasSpeaking: stopped.speaking });
    expect(suppressed.speaking).toBe(false);
    expect(suppressed.aa).toBe(0);

    // 2引数呼び出しは停止状態からの開始判定（0.06以上）を使う。
    expect(toAudioLipSyncFrame({ A: 1 }, 0.04).speaking).toBe(false);
    expect(toAudioLipSyncFrame({ A: 1 }, 0.06).speaking).toBe(true);
});
