import { type FormEvent, useId, useState } from "react";
import {
    type CreateFamilyMemoryPayload,
    createFamilyMemoryItem,
} from "../../features/admin/adminApiClient";
import {
    formatAdminErrorMessage,
    formatFamilyMemoryCategoryLabel,
    handleAdminAuthFailure,
} from "../../features/admin/adminGuard";
import {
    type AdminUserRecord,
    FAMILY_MEMORY_CATEGORIES,
    type FamilyMemoryItem,
    type FamilyMemoryKind,
} from "../../features/admin/adminSchemas";

type FamilyMemoryFormProps = {
    users: AdminUserRecord[];
    onCreated: (item: FamilyMemoryItem) => void;
    onUnauthorized: () => void;
    onForbidden: () => void;
};

/** 共有記憶・メンバー記憶・エピソード・自己成長メモを新規登録するフォーム。 */
export function FamilyMemoryForm({
    users,
    onCreated,
    onUnauthorized,
    onForbidden,
}: FamilyMemoryFormProps) {
    const [kind, setKind] = useState<FamilyMemoryKind>("shared");
    const [userId, setUserId] = useState(users[0]?.user_id ?? "");
    const [category, setCategory] = useState<string>(FAMILY_MEMORY_CATEGORIES[0]);
    const [content, setContent] = useState("");
    const [importance, setImportance] = useState(3);
    const [keywords, setKeywords] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

    const kindId = useId();
    const userSelectId = useId();
    const categoryId = useId();
    const importanceId = useId();
    const contentId = useId();
    const keywordsId = useId();

    const needsMember = kind === "member" || kind === "episode";
    const needsCategory = kind === "shared" || kind === "member";
    const isEpisode = kind === "episode";
    const effectiveUserId = userId || users[0]?.user_id || "";

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmedContent = content.trim();
        if (trimmedContent === "") {
            setErrorMessage(isEpisode ? "要約を入力してください。" : "内容を入力してください。");
            return;
        }
        if (needsMember && effectiveUserId === "") {
            setErrorMessage("対象メンバーを選択してください。");
            return;
        }
        const payload = buildCreatePayload({
            kind,
            userId: effectiveUserId,
            category: category.trim() || "fact",
            content: trimmedContent,
            importance,
            keywords: keywords.trim(),
        });
        setSubmitting(true);
        setErrorMessage(undefined);
        void createFamilyMemoryItem(payload)
            .then((created) => {
                setContent("");
                setKeywords("");
                onCreated(created);
            })
            .catch((error: unknown) => {
                if (handleAdminAuthFailure(error, { onUnauthorized, onForbidden })) return;
                setErrorMessage(formatAdminErrorMessage(error));
            })
            .finally(() => setSubmitting(false));
    };

    return (
        <section className="sincroPortalCard" aria-labelledby="family-memory-create-heading">
            <h2 id="family-memory-create-heading">家族記憶を新規作成</h2>
            {errorMessage && (
                <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                    {errorMessage}
                </div>
            )}
            <form className="sincroPortalForm" onSubmit={handleSubmit}>
                <div className="adminFormGrid">
                    <div className="sincroPortalField">
                        <label htmlFor={kindId}>記憶種別</label>
                        <select
                            id={kindId}
                            className="sincroPortalSelect"
                            value={kind}
                            onChange={(event) => {
                                const value = event.target.value;
                                if (
                                    value === "shared" ||
                                    value === "member" ||
                                    value === "episode" ||
                                    value === "self_note"
                                ) {
                                    setKind(value);
                                }
                            }}
                        >
                            <option value="shared">共有記憶</option>
                            <option value="member">メンバー記憶</option>
                            <option value="episode">エピソード</option>
                            <option value="self_note">自己成長メモ</option>
                        </select>
                    </div>
                    {needsMember && (
                        <div className="sincroPortalField">
                            <label htmlFor={userSelectId}>対象メンバー</label>
                            <select
                                id={userSelectId}
                                className="sincroPortalSelect"
                                value={effectiveUserId}
                                onChange={(event) => setUserId(event.target.value)}
                            >
                                {users.map((user) => (
                                    <option key={user.user_id} value={user.user_id}>
                                        {user.display_name} ({user.user_id})
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                    {needsCategory && (
                        <div className="sincroPortalField">
                            <label htmlFor={categoryId}>カテゴリ</label>
                            <select
                                id={categoryId}
                                className="sincroPortalSelect"
                                value={category}
                                onChange={(event) => setCategory(event.target.value)}
                            >
                                {FAMILY_MEMORY_CATEGORIES.map((cat) => (
                                    <option key={cat} value={cat}>
                                        {formatFamilyMemoryCategoryLabel(cat)}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                    {!isEpisode && (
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
                                        Math.min(5, Math.max(1, Number(event.target.value) || 3)),
                                    )
                                }
                            />
                        </div>
                    )}
                </div>

                <div className="sincroPortalField">
                    <label htmlFor={contentId}>{isEpisode ? "エピソード要約" : "記憶内容"}</label>
                    <textarea
                        id={contentId}
                        className="sincroPortalTextarea"
                        value={content}
                        onChange={(event) => setContent(event.target.value)}
                        maxLength={2000}
                        required
                    />
                </div>

                {isEpisode && (
                    <div className="sincroPortalField">
                        <label htmlFor={keywordsId}>検索キーワード（任意）</label>
                        <input
                            id={keywordsId}
                            type="text"
                            className="sincroPortalInput"
                            value={keywords}
                            onChange={(event) => setKeywords(event.target.value)}
                            maxLength={500}
                            placeholder="例: 旅行 温泉 週末"
                        />
                    </div>
                )}

                <div className="sincroPortalActions">
                    <button type="submit" className="sincroPortalButton" disabled={submitting}>
                        {submitting ? "作成中..." : "記憶を作成"}
                    </button>
                </div>
            </form>
        </section>
    );
}

function buildCreatePayload(params: {
    kind: FamilyMemoryKind;
    userId: string;
    category: string;
    content: string;
    importance: number;
    keywords: string;
}): CreateFamilyMemoryPayload {
    switch (params.kind) {
        case "shared":
            return {
                kind: "shared",
                category: params.category,
                content: params.content,
                importance: params.importance,
            };
        case "member":
            return {
                kind: "member",
                user_id: params.userId,
                category: params.category,
                content: params.content,
                importance: params.importance,
            };
        case "episode":
            return {
                kind: "episode",
                speaker_user_id: params.userId,
                summary: params.content,
                ...(params.keywords !== "" ? { keywords: params.keywords } : {}),
            };
        case "self_note":
            return {
                kind: "self_note",
                content: params.content,
                importance: params.importance,
            };
    }
}
