import { type FormEvent, useEffect, useId, useState } from "react";
import { patchAdminUser } from "../../features/admin/adminApiClient";
import type { AdminUserRecord } from "../../features/admin/adminSchemas";
import type { AuthRole } from "../../features/auth/authSchemas";

type MemberAccountFormProps = {
    user: AdminUserRecord;
    disabled: boolean;
    onBusyChange: (busy: boolean) => void;
    onSaved: (message: string) => void;
    onError: (error: unknown) => void;
};

/**
 * 認証アカウント本体の表示名（`auth_users.display_name`）とロールを更新するサブフォーム。
 * 家族キャラクター向けプロフィール（`MemberProfileForm`）と責務を分離して表示する。
 */
export function MemberAccountForm({
    user,
    disabled,
    onBusyChange,
    onSaved,
    onError,
}: MemberAccountFormProps) {
    const [displayName, setDisplayName] = useState(user.display_name);
    const [role, setRole] = useState<AuthRole>(user.role);
    const displayNameId = useId();
    const roleId = useId();

    useEffect(() => {
        setDisplayName(user.display_name);
    }, [user.display_name]);

    useEffect(() => {
        setRole(user.role);
    }, [user.role]);

    const handleDisplayNameSave = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmed = displayName.trim();
        if (trimmed === "" || trimmed === user.display_name) return;
        onBusyChange(true);
        void patchAdminUser(user.user_id, { display_name: trimmed })
            .then(() => {
                onSaved("アカウント表示名を更新しました。");
            })
            .catch(onError)
            .finally(() => onBusyChange(false));
    };

    const handleRoleSave = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (role === user.role) return;
        onBusyChange(true);
        void patchAdminUser(user.user_id, { role })
            .then(() => {
                onSaved("ロールを更新しました。");
            })
            .catch(onError)
            .finally(() => onBusyChange(false));
    };

    return (
        <div className="adminUserCard__subSection">
            <h3>アカウント設定（表示名・ロール）</h3>
            <form className="adminFormGrid" onSubmit={handleDisplayNameSave}>
                <div className="sincroPortalField">
                    <label htmlFor={displayNameId}>アカウント表示名</label>
                    <input
                        id={displayNameId}
                        type="text"
                        className="sincroPortalInput"
                        value={displayName}
                        onChange={(event) => setDisplayName(event.target.value)}
                        maxLength={64}
                        required
                    />
                </div>
                <div className="sincroPortalActions">
                    <button
                        type="submit"
                        className="sincroPortalButton sincroPortalButton--secondary"
                        disabled={
                            disabled ||
                            displayName.trim() === "" ||
                            displayName.trim() === user.display_name
                        }
                    >
                        表示名を保存
                    </button>
                </div>
            </form>

            <form className="adminFormGrid" onSubmit={handleRoleSave}>
                <div className="sincroPortalField">
                    <label htmlFor={roleId}>ロール</label>
                    <select
                        id={roleId}
                        className="sincroPortalSelect"
                        value={role}
                        onChange={(event) => {
                            const value = event.target.value;
                            if (value === "admin" || value === "member" || value === "guest") {
                                setRole(value);
                            }
                        }}
                    >
                        <option value="admin">管理者</option>
                        <option value="member">メンバー</option>
                        <option value="guest">ゲスト</option>
                    </select>
                </div>
                <div className="sincroPortalActions">
                    <button
                        type="submit"
                        className="sincroPortalButton sincroPortalButton--secondary"
                        disabled={disabled || role === user.role}
                    >
                        ロールを保存
                    </button>
                </div>
            </form>
        </div>
    );
}
