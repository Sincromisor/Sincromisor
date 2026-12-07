import { useId, useState } from "react";
import { refreshLocalLibrary } from "../../../../character/scene/packages/localLibrary";
import {
    deleteLocalScenePackage,
    importLocalScenePackage,
    LocalSceneDuplicateError,
    LocalSceneImportError,
} from "../../../../character/scene/packages/localScenePackages";
import { parsePackageKey } from "../../../../character/scene/packages/scenePackageKey";
import { frontendLogger } from "../../../../shared/logging/appLogger";
import { SettingsButton, SettingsHint } from "../primitives/settingsPrimitives";

/** 失敗時は現在の選択に触れず、作者が修正できる原因だけを画面へ示す。 */
function importProblem(error: unknown) {
    if (error instanceof LocalSceneDuplicateError)
        return "同じIDの個人背景があります。別のIDを使うか、既存の背景を削除してください。";
    if (error instanceof LocalSceneImportError) return error.userMessage;
    if (error instanceof DOMException && error.name === "QuotaExceededError")
        return "ブラウザーの保存容量が不足しています。不要な個人背景を削除してから追加してください。";
    return "背景を保存できませんでした。このブラウザーの保存設定を確認してください。";
}

/** 追加・削除の対象を個人の保存領域に限定する。選択は共通のシーン欄が持つ。 */
export function LocalSceneField({ sceneId, label }: { sceneId: string; label: string }) {
    const [busy, setBusy] = useState(false),
        [message, setMessage] = useState("");
    const id = useId();
    const key = parsePackageKey(sceneId);
    const add = async (file: File) => {
        setBusy(true);
        setMessage("背景を確認しています。");
        try {
            const pkg = await importLocalScenePackage(file);
            await refreshLocalLibrary();
            setMessage(`「${pkg.label}」を追加しました。シーン欄から選べます。`);
        } catch (error) {
            frontendLogger.warn("個人背景の追加に失敗しました。", { error });
            setMessage(importProblem(error));
        } finally {
            setBusy(false);
        }
    };
    const remove = async () => {
        if (
            key?.source !== "local" ||
            !window.confirm(`個人背景「${label}」をこのブラウザーから削除しますか？`)
        )
            return;
        setBusy(true);
        try {
            await deleteLocalScenePackage(key.id);
            await refreshLocalLibrary();
            setMessage(`「${label}」を削除しました。`);
        } catch (error) {
            frontendLogger.warn("個人背景の削除に失敗しました。", { error });
            setMessage("背景を削除できませんでした。もう一度お試しください。");
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="settingsPrimitiveFieldStack">
            <label htmlFor={id}>個人背景を追加（ZIP）</label>
            <input
                id={id}
                type="file"
                accept=".zip,application/zip"
                disabled={busy}
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) void add(file);
                }}
            />
            <SettingsHint>
                追加した背景は、このブラウザーで利用できます。{" "}
                <a href="/scene-examples/afternoon-room.zip" download>
                    作例ZIPをダウンロード
                </a>
            </SettingsHint>
            {key?.source === "local" && (
                <SettingsButton
                    type="button"
                    disabled={busy}
                    tone="danger"
                    onClick={() => void remove()}
                >
                    選択中の個人背景を削除
                </SettingsButton>
            )}
            <span role="status">{message}</span>
        </div>
    );
}
