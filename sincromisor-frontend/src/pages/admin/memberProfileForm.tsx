import { type FormEvent, useEffect, useId, useState } from "react";
import { upsertFamilyMember } from "../../features/admin/adminApiClient";
import type { AdminUserRecord, FamilyMemberProfile } from "../../features/admin/adminSchemas";

type MemberProfileFormProps = {
    user: AdminUserRecord;
    familyProfile?: FamilyMemberProfile;
    disabled: boolean;
    onBusyChange: (busy: boolean) => void;
    onSaved: (message: string) => void;
    onError: (error: unknown) => void;
};

/** 家族キャラクター向けの呼び方・続柄（`family_members`）を保存するサブフォーム。 */
export function MemberProfileForm({
    user,
    familyProfile,
    disabled,
    onBusyChange,
    onSaved,
    onError,
}: MemberProfileFormProps) {
    const [nickname, setNickname] = useState(familyProfile?.nickname ?? "");
    const [relationship, setRelationship] = useState(familyProfile?.relationship ?? "");
    const nicknameId = useId();
    const relationshipId = useId();

    useEffect(() => {
        setNickname(familyProfile?.nickname ?? "");
        setRelationship(familyProfile?.relationship ?? "");
    }, [familyProfile?.nickname, familyProfile?.relationship]);

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        onBusyChange(true);
        void upsertFamilyMember(user.user_id, {
            display_name: user.display_name,
            nickname: nickname.trim() || undefined,
            relationship: relationship.trim() || undefined,
            role: user.role,
        })
            .then(() => {
                onSaved("家族キャラクター向けの呼び方・続柄を保存しました。");
            })
            .catch(onError)
            .finally(() => onBusyChange(false));
    };

    return (
        <form className="adminUserCard__subSection" onSubmit={handleSubmit}>
            <h3>家族キャラクター向けの呼び方・続柄</h3>
            <div className="adminFormGrid">
                <div className="sincroPortalField">
                    <label htmlFor={nicknameId}>呼び方</label>
                    <input
                        id={nicknameId}
                        type="text"
                        className="sincroPortalInput"
                        value={nickname}
                        onChange={(event) => setNickname(event.target.value)}
                        maxLength={64}
                        placeholder="例: パパ / はなちゃん"
                    />
                </div>
                <div className="sincroPortalField">
                    <label htmlFor={relationshipId}>続柄・関係</label>
                    <input
                        id={relationshipId}
                        type="text"
                        className="sincroPortalInput"
                        value={relationship}
                        onChange={(event) => setRelationship(event.target.value)}
                        maxLength={64}
                        placeholder="例: 父 / 長女"
                    />
                </div>
                <div className="sincroPortalActions">
                    <button
                        type="submit"
                        className="sincroPortalButton sincroPortalButton--secondary"
                        disabled={disabled}
                    >
                        呼び方・続柄を保存
                    </button>
                </div>
            </div>
        </form>
    );
}
