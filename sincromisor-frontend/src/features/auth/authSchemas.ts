import type {
    PublicKeyCredentialCreationOptionsJSON,
    PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { z } from "zod";

/** 認証システムのロール定義。 */
export const authRoleSchema = z.enum(["admin", "member", "guest"]);

/** 認証機能の動作モード。 */
export const authModeSchema = z.enum(["disabled", "passkey"]);

/** 招待トークンの種別。 */
export const inviteKindSchema = z.enum(["bootstrap", "invite", "recovery"]);

/** 認証済みユーザーの基本情報。 */
export const authUserSchema = z.object({
    user_id: z.string(),
    display_name: z.string(),
    role: authRoleSchema,
});

/** `GET /api/v1/auth/me` の応答スキーマ。外部境界の `null` を `undefined` へ正規化する。 */
export const authMeResponseSchema = z
    .object({
        mode: authModeSchema,
        initialized: z.boolean(),
        authenticated: z.boolean(),
        user: authUserSchema.nullable(),
    })
    .transform((value) => ({
        mode: value.mode,
        initialized: value.initialized,
        authenticated: value.authenticated,
        user: value.user ?? undefined,
    }));

/** 登録済み Passkey の応答スキーマ。 */
export const passkeyRecordSchema = z
    .object({
        credential_id: z.string(),
        label: z.string(),
        transports: z.array(z.string()),
        backup_eligible: z.boolean(),
        backup_state: z.boolean(),
        created_at: z.string(),
        last_used_at: z.string().nullable(),
    })
    .transform((value) => ({
        credential_id: value.credential_id,
        label: value.label,
        transports: value.transports,
        backup_eligible: value.backup_eligible,
        backup_state: value.backup_state,
        created_at: value.created_at,
        last_used_at: value.last_used_at ?? undefined,
    }));

/** `GET /api/v1/auth/passkeys` の応答スキーマ。 */
export const passkeyListResponseSchema = z.object({
    passkeys: z.array(passkeyRecordSchema),
});

/** `POST /api/v1/auth/passkeys` の応答スキーマ。 */
export const passkeyAddResponseSchema = z.object({
    passkey: passkeyRecordSchema,
});

/** 登録・ログイン検証成功時の応答スキーマ。 */
export const authSessionResponseSchema = z.object({
    authenticated: z.boolean(),
    user: authUserSchema,
});

/** `PATCH /api/v1/auth/me` の応答スキーマ。 */
export const authUserUpdateResponseSchema = z.object({
    user: authUserSchema,
});

/** `POST /api/v1/auth/register/preview` の応答スキーマ。 */
export const registerPreviewResponseSchema = z.object({
    kind: inviteKindSchema,
    role: authRoleSchema,
    display_name_hint: z.string(),
});

const authenticatorTransportSchema = z.enum([
    "ble",
    "cable",
    "hybrid",
    "internal",
    "nfc",
    "smart-card",
    "usb",
]);

const credentialDescriptorSchema = z.object({
    id: z.string(),
    type: z.literal("public-key"),
    transports: z.array(authenticatorTransportSchema).optional(),
});

const authenticatorSelectionSchema = z.object({
    authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
    residentKey: z.enum(["discouraged", "preferred", "required"]).optional(),
    requireResidentKey: z.boolean().optional(),
    userVerification: z.enum(["discouraged", "preferred", "required"]).optional(),
});

const webAuthnCreationOptionsSchema: z.ZodType<PublicKeyCredentialCreationOptionsJSON> = z.object({
    rp: z.object({
        id: z.string().optional(),
        name: z.string(),
    }),
    user: z.object({
        id: z.string(),
        name: z.string(),
        displayName: z.string(),
    }),
    challenge: z.string(),
    pubKeyCredParams: z.array(
        z.object({
            type: z.literal("public-key"),
            alg: z.number(),
        }),
    ),
    timeout: z.number().optional(),
    excludeCredentials: z.array(credentialDescriptorSchema).optional(),
    authenticatorSelection: authenticatorSelectionSchema.optional(),
    attestation: z.enum(["none", "indirect", "direct", "enterprise"]).optional(),
});

const webAuthnRequestOptionsSchema: z.ZodType<PublicKeyCredentialRequestOptionsJSON> = z.object({
    challenge: z.string(),
    timeout: z.number().optional(),
    rpId: z.string().optional(),
    allowCredentials: z.array(credentialDescriptorSchema).optional(),
    userVerification: z.enum(["discouraged", "preferred", "required"]).optional(),
});

/** `POST /api/v1/auth/register/options` の応答スキーマ。 */
export const registerOptionsResponseSchema = z.object({
    challenge_id: z.string(),
    kind: inviteKindSchema,
    role: authRoleSchema,
    display_name: z.string(),
    public_key: webAuthnCreationOptionsSchema,
});

/** `POST /api/v1/auth/login/options` の応答スキーマ。 */
export const loginOptionsResponseSchema = z.object({
    challenge_id: z.string(),
    public_key: webAuthnRequestOptionsSchema,
});

/** `POST /api/v1/auth/passkeys/options` の応答スキーマ。 */
export const addPasskeyOptionsResponseSchema = z.object({
    challenge_id: z.string(),
    public_key: webAuthnCreationOptionsSchema,
});

/** API エラー応答の本文スキーマ。`sincro-rtc` は `detail`、`agent-server` は `error` を返すため両方を受理する。 */
export const apiErrorBodySchema = z.object({
    detail: z.string().optional(),
    error: z.string().optional(),
    message: z.string().optional(),
});

export type AuthRole = z.infer<typeof authRoleSchema>;
export type AuthMode = z.infer<typeof authModeSchema>;
export type InviteKind = z.infer<typeof inviteKindSchema>;
export type AuthUser = z.infer<typeof authUserSchema>;
export type AuthMeResponse = z.infer<typeof authMeResponseSchema>;
export type PasskeyRecord = z.infer<typeof passkeyRecordSchema>;
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;
export type RegisterPreviewResponse = z.infer<typeof registerPreviewResponseSchema>;
export type RegisterOptionsResponse = z.infer<typeof registerOptionsResponseSchema>;
export type LoginOptionsResponse = z.infer<typeof loginOptionsResponseSchema>;
export type AddPasskeyOptionsResponse = z.infer<typeof addPasskeyOptionsResponseSchema>;
