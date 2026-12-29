type FamilyMemoryPaginationProps = {
    offset: number;
    limit: number;
    total: number;
    itemCount: number;
    loading: boolean;
    onOffsetChange: (nextOffset: number) => void;
};

/** 家族記憶一覧の現在表示範囲と「前へ / 次へ」ページ送り操作を提供する。 */
export function FamilyMemoryPagination({
    offset,
    limit,
    total,
    itemCount,
    loading,
    onOffsetChange,
}: FamilyMemoryPaginationProps) {
    if (total === 0) return null;
    const start = offset + 1;
    const end = Math.min(total, offset + itemCount);
    const hasPrev = offset > 0;
    const hasNext = offset + limit < total;

    return (
        <nav
            className="sincroPortalActions"
            aria-label="家族記憶のページ移動"
            style={{ justifyContent: "space-between", marginTop: "16px" }}
        >
            <span className="sincroPortalHint">
                全 {total} 件中 {start}〜{end} 件を表示
            </span>
            <div className="sincroPortalActions">
                <button
                    type="button"
                    className="sincroPortalButton sincroPortalButton--secondary"
                    disabled={loading || !hasPrev}
                    onClick={() => onOffsetChange(Math.max(0, offset - limit))}
                >
                    前へ
                </button>
                <button
                    type="button"
                    className="sincroPortalButton sincroPortalButton--secondary"
                    disabled={loading || !hasNext}
                    onClick={() => onOffsetChange(offset + limit)}
                >
                    次へ
                </button>
            </div>
        </nav>
    );
}
