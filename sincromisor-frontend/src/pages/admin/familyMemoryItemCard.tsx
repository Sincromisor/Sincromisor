import { type FormEvent, useId, useState } from "react";
import {
    type UpdateFamilyMemoryPayload,
    updateFamilyMemoryItem,
} from "../../features/admin/adminApiClient";
import {
    formatAdminErrorMessage,
    formatFamilyMemoryCategoryLabel,
    formatFamilyMemoryKindLabel,
    handleAdminAuthFailure,
} from "../../features/admin/adminGuard";
import { FAMILY_MEMORY_CATEGORIES, type FamilyMemoryItem } from "../../features/admin/adminSchemas";
import { formatJstDateTime } from "../../features/auth/talkAuthGuard";

type FamilyMemoryItemCardProps = {
    item: FamilyMemoryItem;
    memberNameById: Map<string, string>;
    onUpdated: (item: FamilyMemoryItem) => void;
    onRequestDelete: (item: FamilyMemoryItem) => void;
    onUnauthorized: () => void;
    onForbidden: () => void;
};

/** 家族記憶 1 件分の表示・インライン編集・削除トリガーを担当するカード。 */
export function FamilyMemoryItemCard({
    item,
    memberNameById,
    onUpdated,
    onRequestDelete,
    onUnauthorized,
    onForbidden,
}: FamilyMemoryItemCardProps) {
    const [editing, setEditing] = useState(false);
    const [textValue, setTextValue] = useState(
        item.kind === "episode" ? item.summary : item.content,
    );
    const [category, setCategory] = useState(
        item.kind === "shared" || item.kind === "member" ? item.category : "fact",
    );
    const [importance, setImportance] = useState(item.kind === "episode" ? 3 : item.importance);
    const [keywords, setKeywords] = useState(item.kind === "episode" ? item.keywords : "");
    const [saving, setSaving] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

    const textId = useId();
    const categoryId = useId();
    const importanceId = useId();
    const keywordsId = useId();

    const startEditing = () => {
        setTextValue(item.kind === "episode" ? item.summary : item.content);
        setCategory(item.kind === "shared" || item.kind === "member" ? item.category : "fact");
        setImportance(item.kind === "episode" ? 3 : item.importance);
        setKeywords(item.kind === "episode" ? item.keywords : "");
        setErrorMessage(undefined);
        setEditing(true);
    };

    const handleSave = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmed = textValue.trim();
        if (trimmed === "") {
            setErrorMessage("本文を入力してください。");
            return;
        }
        const patch = buildUpdatePayload(item, {
            text: trimmed,
            category: category.trim() || "fact",
            importance,
            keywords: keywords.trim(),
        });
        setSaving(true);
        setErrorMessage(undefined);
        void updateFamilyMemoryItem(item.id, patch)
            .then((saved) => {
                setEditing(false);
                onUpdated(saved);
            })
            .catch((error: unknown) => {
                if (handleAdminAuthFailure(error, { onUnauthorized, onForbidden })) return;
                setErrorMessage(formatAdminErrorMessage(error));
            })
            .finally(() => setSaving(false));
    };

    const ownerId =
        item.kind === "member"
            ? item.user_id
            : item.kind === "episode"
              ? item.speaker_user_id
              : undefined;
    const ownerLabel = ownerId ? (memberNameById.get(ownerId) ?? ownerId) : undefined;
    const timestamp = item.kind === "episode" ? item.occurred_at : item.updated_at;

    return (
        <article className="adminMemoryItem">
            <div className="adminMemoryItem__header">
                <div className="sincroPortalActions">
                    <span className="sincroPortalBadge">
                        {formatFamilyMemoryKindLabel(item.kind)}
                    </span>
                    {(item.kind === "shared" || item.kind === "member") && (
                        <span className="sincroPortalBadge">
                            {formatFamilyMemoryCategoryLabel(item.category)}
                        </span>
                    )}
                    {item.kind !== "episode" && (
                        <span className="sincroPortalBadge">重要度 {item.importance}</span>
                    )}
                    {ownerLabel && <span className="sincroPortalBadge">対象: {ownerLabel}</span>}
                </div>
                <div className="sincroPortalActions">
                    {!editing && (
                        <button
                            type="button"
                            className="sincroPortalButton sincroPortalButton--secondary"
                            onClick={startEditing}
                        >
                            編集
                        </button>
                    )}
                    <button
                        type="button"
                        className="sincroPortalButton sincroPortalButton--danger"
                        onClick={() => onRequestDelete(item)}
                    >
                        削除
                    </button>
                </div>
            </div>

            {errorMessage && (
                <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                    {errorMessage}
                </div>
            )}

            {editing ? (
                <form className="sincroPortalForm" onSubmit={handleSave}>
                    <div className="adminFormGrid">
                        {(item.kind === "shared" || item.kind === "member") && (
                            <div className="sincroPortalField">
                                <label htmlFor={categoryId}>カテゴリ</label>
                                <select
                                    id={categoryId}
                                    className="sincroPortalSelect"
                                    value={category}
                                    onChange={(event) => setCategory(event.target.value)}
                                >
                                    {!FAMILY_MEMORY_CATEGORIES.some((cat) => cat === category) && (
                                        <option value={category}>{category}</option>
                                    )}
                                    {FAMILY_MEMORY_CATEGORIES.map((cat) => (
                                        <option key={cat} value={cat}>
                                            {formatFamilyMemoryCategoryLabel(cat)}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}
                        {item.kind !== "episode" && (
                            <div className="sincroPortalField">
                                <label htmlFor={importanceId}>重要度（1〜5）</label>
                                <input
                                    id={importanceId}
                                    type="number"
                                    min={1}
                                    max={5}
                                    className="sincroPortalInput"
                                    value={importance}
                                    onChange={(event) =>
                                        setImportance(
                                            Math.min(
                                                5,
                                                Math.max(1, Number(event.target.value) || 3),
                                            ),
                                        )
                                    }
                                />
                            </div>
                        )}
                    </div>
                    <div className="sincroPortalField">
                        <label htmlFor={textId}>
                            {item.kind === "episode" ? "エピソード要約" : "記憶内容"}
                        </label>
                        <textarea
                            id={textId}
                            className="sincroPortalTextarea"
                            value={textValue}
                            onChange={(event) => setTextValue(event.target.value)}
                            maxLength={2000}
                            required
                        />
                    </div>
                    {item.kind === "episode" && (
                        <div className="sincroPortalField">
                            <label htmlFor={keywordsId}>検索キーワード</label>
                            <input
                                id={keywordsId}
                                type="text"
                                className="sincroPortalInput"
                                value={keywords}
                                onChange={(event) => setKeywords(event.target.value)}
                                maxLength={500}
                            />
                        </div>
                    )}
                    <div className="sincroPortalActions">
                        <button type="submit" className="sincroPortalButton" disabled={saving}>
                            {saving ? "保存中..." : "変更を保存"}
                        </button>
                        <button
                            type="button"
                            className="sincroPortalButton sincroPortalButton--secondary"
                            onClick={() => setEditing(false)}
                            disabled={saving}
                        >
                            キャンセル
                        </button>
                    </div>
                </form>
            ) : (
                <>
                    <p className="adminMemoryItem__content">
                        {item.kind === "episode" ? item.summary : item.content}
                    </p>
                    <div className="sincroPortalMeta">
                        <span>更新: {formatJstDateTime(timestamp)}</span>
                        {item.kind === "episode" && item.keywords && (
                            <span>キーワード: {item.keywords}</span>
                        )}
                        <span className="sincroPortalCode">{item.id}</span>
                    </div>
                </>
            )}
        </article>
    );
}

function buildUpdatePayload(
    item: FamilyMemoryItem,
    values: { text: string; category: string; importance: number; keywords: string },
): UpdateFamilyMemoryPayload {
    if (item.kind === "episode") {
        return {
            kind: "episode",
            summary: values.text,
            keywords: values.keywords,
        };
    }
    if (item.kind === "self_note") {
        return {
            kind: "self_note",
            content: values.text,
            importance: values.importance,
        };
    }
    return {
        kind: item.kind,
        category: values.category,
        content: values.text,
        importance: values.importance,
    };
}
