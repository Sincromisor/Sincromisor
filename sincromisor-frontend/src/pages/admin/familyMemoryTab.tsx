import { type FormEvent, useCallback, useEffect, useId, useMemo, useState } from "react";
import {
    deleteFamilyMemoryItem,
    fetchFamilyMemoryItems,
} from "../../features/admin/adminApiClient";
import {
    formatAdminErrorMessage,
    formatFamilyMemoryKindLabel,
    handleAdminAuthFailure,
} from "../../features/admin/adminGuard";
import type {
    AdminUserRecord,
    FamilyMemoryItem,
    FamilyMemoryKind,
} from "../../features/admin/adminSchemas";
import { ConfirmActionDialog } from "../../features/auth/react/confirmActionDialog";
import { FamilyMemoryForm } from "./familyMemoryForm";
import { FamilyMemoryItemCard } from "./familyMemoryItemCard";
import { FamilyMemoryPagination } from "./familyMemoryPagination";

const FAMILY_MEMORY_PAGE_SIZE = 50;

type FamilyMemoryTabProps = {
    users: AdminUserRecord[];
    onUnauthorized: () => void;
    onForbidden: () => void;
};

/**
 * 管理者コンソールの「家族記憶メンテナンス」タブ。
 * 種別・対象メンバー・FTS5 検索語による絞り込み一覧、新規作成、編集、確認付き削除を提供する。
 */
export function FamilyMemoryTab({ users, onUnauthorized, onForbidden }: FamilyMemoryTabProps) {
    const [kindFilter, setKindFilter] = useState<FamilyMemoryKind | "">("");
    const [userFilter, setUserFilter] = useState("");
    const [queryInput, setQueryInput] = useState("");
    const [appliedQuery, setAppliedQuery] = useState("");
    const [offset, setOffset] = useState(0);
    const [items, setItems] = useState<FamilyMemoryItem[]>([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
    const [statusMessage, setStatusMessage] = useState<string | undefined>(undefined);
    const [deletingTarget, setDeletingTarget] = useState<FamilyMemoryItem | undefined>(undefined);
    const [deletingBusy, setDeletingBusy] = useState(false);

    const kindFilterId = useId();
    const userFilterId = useId();
    const queryFilterId = useId();

    const memberNameById = useMemo(
        () => new Map(users.map((user) => [user.user_id, user.display_name])),
        [users],
    );

    const loadItems = useCallback(
        async (signal?: AbortSignal) => {
            setLoading(true);
            setErrorMessage(undefined);
            try {
                const response = await fetchFamilyMemoryItems(
                    {
                        kind: kindFilter === "" ? undefined : kindFilter,
                        userId: userFilter === "" ? undefined : userFilter,
                        query: appliedQuery === "" ? undefined : appliedQuery,
                        limit: FAMILY_MEMORY_PAGE_SIZE,
                        offset,
                    },
                    signal,
                );
                setItems(response.items);
                setTotal(response.total);
            } catch (error: unknown) {
                if (signal?.aborted) return;
                if (handleAdminAuthFailure(error, { onUnauthorized, onForbidden })) return;
                setErrorMessage(formatAdminErrorMessage(error));
            } finally {
                if (!signal?.aborted) {
                    setLoading(false);
                }
            }
        },
        [appliedQuery, kindFilter, offset, onForbidden, onUnauthorized, userFilter],
    );

    useEffect(() => {
        const controller = new AbortController();
        void loadItems(controller.signal);
        return () => controller.abort();
    }, [loadItems]);

    const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setOffset(0);
        setAppliedQuery(queryInput.trim());
    };

    const handleConfirmDelete = () => {
        if (!deletingTarget) return;
        const target = deletingTarget;
        const wasLastOnPage = items.length === 1 && offset > 0;
        setDeletingBusy(true);
        setErrorMessage(undefined);
        setStatusMessage(undefined);
        void deleteFamilyMemoryItem(target.id, target.kind)
            .then(() => {
                setItems((current) =>
                    current.filter((item) => !(item.id === target.id && item.kind === target.kind)),
                );
                setTotal((current) => Math.max(0, current - 1));
                setStatusMessage("記憶を削除しました。");
                if (wasLastOnPage) {
                    setOffset((current) => Math.max(0, current - FAMILY_MEMORY_PAGE_SIZE));
                } else {
                    // 途中ページ削除時に次ページ先頭を繰り上げてページ境界のスキップを防ぐ。
                    void loadItems();
                }
            })
            .catch((error: unknown) => {
                if (handleAdminAuthFailure(error, { onUnauthorized, onForbidden })) return;
                setErrorMessage(formatAdminErrorMessage(error));
            })
            .finally(() => {
                setDeletingBusy(false);
                setDeletingTarget(undefined);
            });
    };

    return (
        <div className="adminTabPanelBody">
            <FamilyMemoryForm
                users={users}
                onCreated={() => {
                    setStatusMessage("記憶を作成しました。");
                    if (offset !== 0) {
                        setOffset(0);
                    } else {
                        void loadItems();
                    }
                }}
                onUnauthorized={onUnauthorized}
                onForbidden={onForbidden}
            />

            <section className="sincroPortalCard" aria-labelledby="family-memory-list-heading">
                <h2 id="family-memory-list-heading">記憶の検索と一覧（{total} 件）</h2>
                {statusMessage && (
                    <div className="sincroPortalBanner sincroPortalBanner--ok" role="status">
                        {statusMessage}
                    </div>
                )}
                {errorMessage && (
                    <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                        {errorMessage}
                    </div>
                )}

                <form
                    className="adminFormGrid"
                    onSubmit={handleSearchSubmit}
                    style={{ marginBottom: "18px" }}
                >
                    <div className="sincroPortalField">
                        <label htmlFor={kindFilterId}>種別</label>
                        <select
                            id={kindFilterId}
                            className="sincroPortalSelect"
                            value={kindFilter}
                            onChange={(event) => {
                                const value = event.target.value;
                                if (
                                    value === "" ||
                                    value === "shared" ||
                                    value === "member" ||
                                    value === "episode" ||
                                    value === "self_note"
                                ) {
                                    setOffset(0);
                                    setKindFilter(value);
                                }
                            }}
                        >
                            <option value="">すべて</option>
                            <option value="shared">共有記憶</option>
                            <option value="member">メンバー記憶</option>
                            <option value="episode">エピソード</option>
                            <option value="self_note">自己成長メモ</option>
                        </select>
                    </div>
                    <div className="sincroPortalField">
                        <label htmlFor={userFilterId}>メンバー</label>
                        <select
                            id={userFilterId}
                            className="sincroPortalSelect"
                            value={userFilter}
                            onChange={(event) => {
                                setOffset(0);
                                setUserFilter(event.target.value);
                            }}
                        >
                            <option value="">全員</option>
                            {users.map((user) => (
                                <option key={user.user_id} value={user.user_id}>
                                    {user.display_name}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div className="sincroPortalField">
                        <label htmlFor={queryFilterId}>検索語（FTS5）</label>
                        <input
                            id={queryFilterId}
                            type="search"
                            className="sincroPortalInput"
                            value={queryInput}
                            onChange={(event) => setQueryInput(event.target.value)}
                            placeholder="例: コーヒー"
                        />
                    </div>
                    <div className="sincroPortalActions">
                        <button type="submit" className="sincroPortalButton">
                            検索
                        </button>
                    </div>
                </form>

                {loading && items.length === 0 ? (
                    <p className="sincroPortalHint">家族記憶を読み込んでいます...</p>
                ) : items.length === 0 ? (
                    <p className="sincroPortalHint">条件に一致する家族記憶はありません。</p>
                ) : (
                    <>
                        <div className="sincroPortalStack">
                            {items.map((item) => (
                                <FamilyMemoryItemCard
                                    key={`${item.kind}:${item.id}`}
                                    item={item}
                                    memberNameById={memberNameById}
                                    onUpdated={(saved) => {
                                        setItems((current) =>
                                            current.map((entry) =>
                                                entry.id === saved.id && entry.kind === saved.kind
                                                    ? saved
                                                    : entry,
                                            ),
                                        );
                                        setStatusMessage("記憶を更新しました。");
                                    }}
                                    onRequestDelete={setDeletingTarget}
                                    onUnauthorized={onUnauthorized}
                                    onForbidden={onForbidden}
                                />
                            ))}
                        </div>
                        <FamilyMemoryPagination
                            offset={offset}
                            limit={FAMILY_MEMORY_PAGE_SIZE}
                            total={total}
                            itemCount={items.length}
                            loading={loading}
                            onOffsetChange={setOffset}
                        />
                    </>
                )}
            </section>

            <ConfirmActionDialog
                open={deletingTarget !== undefined}
                title="記憶を削除しますか？"
                description={
                    deletingTarget
                        ? `${formatFamilyMemoryKindLabel(deletingTarget.kind)}「${
                              deletingTarget.kind === "episode"
                                  ? deletingTarget.summary.slice(0, 60)
                                  : deletingTarget.content.slice(0, 60)
                          }」を削除します。`
                        : ""
                }
                confirmLabel="削除する"
                pending={deletingBusy}
                onConfirm={handleConfirmDelete}
                onCancel={() => setDeletingTarget(undefined)}
            />
        </div>
    );
}
