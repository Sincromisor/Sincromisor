import { VRMUtils } from "@pixiv/three-vrm";
import { Group, Scene } from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { frontendLogger } from "../../../shared/logging/appLogger";
import * as avatarProfileClone from "../../avatarProfile/avatarMotionProfileClone";
import { CharacterBehaviorState } from "../../behavior/characterBehaviorState";
import type { VRMCamera } from "../../scene/vrmCamera";
import { VRMCharacterManager } from "../vrmCharacterManager";
import { createVrmModelRuntime } from "../vrmModelRuntime";

const { requests, retargetSpy, getProfileSpy } = vi.hoisted(() => ({
    requests: [] as Array<{
        url: string;
        success: (gltf: GLTF) => void;
        failure: (error: Error) => void;
    }>,
    retargetSpy: vi.fn((_pose: unknown, _timeMs: number, _runtime?: unknown) => ({
        active: false,
        confidence: 0,
        degradedToFaceOnly: true,
        fallbackReason: "pose_retarget_disabled",
        arms: {},
        upperBody: {},
        solverProbes: {},
    })),
    getProfileSpy: vi.fn(),
}));

vi.mock("three/examples/jsm/loaders/GLTFLoader.js", () => ({
    GLTFLoader: class {
        register() {}
        load(
            url: string,
            success: (gltf: GLTF) => void,
            _progress: unknown,
            failure: (error: Error) => void,
        ) {
            requests.push({ url, success, failure });
        }
    },
}));

vi.mock("../vrmModelRuntime", () => ({
    createVrmModelRuntime: vi.fn(({ vrm }) => ({
        vrm,
        sincroPoseRetargeter: {
            getAvatarMotionProfile: getProfileSpy,
            retarget: retargetSpy,
            reset: vi.fn(),
            setConfig: vi.fn(),
        },
        poseComposer: {
            compose: vi.fn(() => ({
                schemaVersion: "sincro.vrm-pose-composer.v1",
                active: false,
                warnings: [],
                layers: [],
                ownedBones: [],
                finalPose: {},
            })),
            reset: vi.fn(),
            getChatPosture: vi.fn(),
        },
    })),
}));

beforeEach(() => {
    requests.length = 0;
    retargetSpy.mockClear();
    getProfileSpy.mockReset();
    vi.spyOn(frontendLogger, "error").mockImplementation(() => {});
    vi.spyOn(VRMUtils, "removeUnnecessaryVertices").mockImplementation(() => {});
    vi.spyOn(VRMUtils, "combineSkeletons").mockImplementation(() => {});
    vi.spyOn(VRMUtils, "combineMorphs").mockImplementation(() => {});
    vi.spyOn(VRMUtils, "deepDispose").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

function makeGltf(name: string): GLTF {
    const scene = new Group();
    scene.name = name;
    return {
        scene,
        userData: {
            vrm: {
                scene,
                humanoid: { getNormalizedBoneNode: () => undefined },
                meta: { metaVersion: "1" },
                update: vi.fn(),
            },
        },
    } as unknown as GLTF; // reason: テスト用の最小GLTFダミーであり、実VRMローダーの結果を模すため。
}

it("モデル採用時にプロファイルをキャッシュし、連続フレームの再変換を防いでモデル交換で更新する", async () => {
    const minimalSpy = vi
        .spyOn(avatarProfileClone, "toMinimalAvatarMotionProfile")
        .mockImplementation(
            (profile) =>
                ({
                    schemaVersion: "sincro.avatar-motion-profile.v1",
                    profileTag: profile.schemaVersion,
                }) as unknown as ReturnType<typeof avatarProfileClone.toMinimalAvatarMotionProfile>, // reason: キャッシュ検証用の最小タグ付きダミープロファイル。
        );

    const profileA = { schemaVersion: "profile-A" };
    const profileB = { schemaVersion: "profile-B" };
    getProfileSpy.mockReturnValueOnce(profileA).mockReturnValueOnce(profileB);

    const manager = new VRMCharacterManager({
        scene: new Scene(),
        vrmCamera: {} as VRMCamera, // reason: カメラ本体を使わない単体検証のダミー。
        vrmUrl: "model-a",
    });
    requests[0]?.success(makeGltf("A"));
    await manager.ready;

    expect(createVrmModelRuntime).toHaveBeenCalledTimes(1);
    expect(getProfileSpy).toHaveBeenCalledTimes(1);
    expect(minimalSpy).toHaveBeenCalledTimes(1);

    // 同一モデルで連続更新してもプロファイル取得・最小変換と非許可フォールバック生成を繰り返さない。
    CharacterBehaviorState.getManager().setTalkMode("chat", 100);
    manager.update(100);
    manager.update(116);
    manager.update(132);
    expect(getProfileSpy).toHaveBeenCalledTimes(1);
    expect(minimalSpy).toHaveBeenCalledTimes(1);
    expect(retargetSpy.mock.calls[0]?.[0]).toBe(retargetSpy.mock.calls[1]?.[0]);
    expect(retargetSpy.mock.calls[1]?.[0]).toBe(retargetSpy.mock.calls[2]?.[0]);

    // モデル交換時には新しいプロファイルでキャッシュを更新する。
    const replacing = manager.replaceVrm("model-b");
    requests[1]?.success(makeGltf("B"));
    await replacing;
    expect(getProfileSpy).toHaveBeenCalledTimes(2);
    expect(minimalSpy).toHaveBeenCalledTimes(2);
    manager.update(148);
    expect(getProfileSpy).toHaveBeenCalledTimes(2);
    expect(minimalSpy).toHaveBeenCalledTimes(2);
    expect(retargetSpy.mock.calls[retargetSpy.mock.calls.length - 1]?.[2]).toMatchObject({
        profile: { profileTag: "profile-B" },
    });
});
