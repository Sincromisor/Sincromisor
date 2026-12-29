package auth

import (
	"fmt"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

// WebAuthnVerifier はWebAuthn登録・ログインのオプション生成と応答検証を抽象化する境界である。
//
// 本番ではgo-webauthn/webauthn実装を使い、HTTP単体テストでは擬似認証器やスタブ実装を注入して
// セッション発行・招待消費・エラー分類を検証できる。
type WebAuthnVerifier interface {
	BeginRegistration(user User, existing []Passkey) (*protocol.CredentialCreation, *webauthn.SessionData, error)
	VerifyRegistration(user User, existing []Passkey, session webauthn.SessionData, rawResponse []byte) (Passkey, error)
	BeginDiscoverableLogin() (*protocol.CredentialAssertion, *webauthn.SessionData, error)
	VerifyDiscoverableLogin(
		lookup func(credentialID, userHandle []byte) (User, []Passkey, error),
		session webauthn.SessionData,
		rawResponse []byte,
	) (User, Passkey, error)
}

type goWebAuthnVerifier struct {
	wa *webauthn.WebAuthn
}

// NewGoWebAuthnVerifier は検証済みAuthConfigからgo-webauthnベースの検証器を構築する。
func NewGoWebAuthnVerifier(cfg config.AuthConfig) (WebAuthnVerifier, error) {
	wa, err := webauthn.New(&webauthn.Config{
		RPDisplayName: cfg.RPName,
		RPID:          cfg.RPID,
		RPOrigins:     cfg.Origins,
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey:        protocol.ResidentKeyRequirementRequired,
			RequireResidentKey: protocol.ResidentKeyRequired(),
			UserVerification:   protocol.VerificationPreferred,
		},
		AttestationPreference: protocol.PreferNoAttestation,
	})
	if err != nil {
		return nil, fmt.Errorf("create go-webauthn instance: %w", err)
	}
	return &goWebAuthnVerifier{wa: wa}, nil
}

func (v *goWebAuthnVerifier) BeginRegistration(
	user User,
	existing []Passkey,
) (*protocol.CredentialCreation, *webauthn.SessionData, error) {
	waUser := toWebAuthnUser(user, existing)
	exclusions := make([]protocol.CredentialDescriptor, 0, len(waUser.credentials))
	for _, cred := range waUser.credentials {
		exclusions = append(exclusions, cred.Descriptor())
	}
	opts := []webauthn.RegistrationOption{
		webauthn.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired),
	}
	if len(exclusions) > 0 {
		opts = append(opts, webauthn.WithExclusions(exclusions))
	}
	return v.wa.BeginRegistration(waUser, opts...)
}

func (v *goWebAuthnVerifier) VerifyRegistration(
	user User,
	existing []Passkey,
	session webauthn.SessionData,
	rawResponse []byte,
) (Passkey, error) {
	parsed, err := protocol.ParseCredentialCreationResponseBytes(rawResponse)
	if err != nil {
		return Passkey{}, fmt.Errorf("parse webauthn creation response: %w", err)
	}
	waUser := toWebAuthnUser(user, existing)
	cred, err := v.wa.CreateCredential(waUser, session, parsed)
	if err != nil {
		return Passkey{}, fmt.Errorf("verify webauthn registration: %w", err)
	}
	return fromWebAuthnCredential(user.UserID, cred), nil
}

func (v *goWebAuthnVerifier) BeginDiscoverableLogin() (*protocol.CredentialAssertion, *webauthn.SessionData, error) {
	return v.wa.BeginDiscoverableLogin(
		webauthn.WithUserVerification(protocol.VerificationPreferred),
	)
}

func (v *goWebAuthnVerifier) VerifyDiscoverableLogin(
	lookup func(credentialID, userHandle []byte) (User, []Passkey, error),
	session webauthn.SessionData,
	rawResponse []byte,
) (User, Passkey, error) {
	parsed, err := protocol.ParseCredentialRequestResponseBytes(rawResponse)
	if err != nil {
		return User{}, Passkey{}, fmt.Errorf("parse webauthn assertion response: %w", err)
	}
	var resolvedUser User
	handler := func(rawID, userHandle []byte) (webauthn.User, error) {
		user, keys, lookupErr := lookup(rawID, userHandle)
		if lookupErr != nil {
			return nil, lookupErr
		}
		resolvedUser = user
		return toWebAuthnUser(user, keys), nil
	}
	_, cred, err := v.wa.ValidatePasskeyLogin(handler, session, parsed)
	if err != nil {
		return User{}, Passkey{}, fmt.Errorf("verify webauthn login: %w", err)
	}
	return resolvedUser, fromWebAuthnCredential(resolvedUser.UserID, cred), nil
}

type webAuthnUser struct {
	user        User
	credentials []webauthn.Credential
}

func toWebAuthnUser(user User, keys []Passkey) webAuthnUser {
	creds := make([]webauthn.Credential, 0, len(keys))
	for _, key := range keys {
		transports := make([]protocol.AuthenticatorTransport, 0, len(key.Transports))
		for _, t := range key.Transports {
			transports = append(transports, protocol.AuthenticatorTransport(t))
		}
		creds = append(creds, webauthn.Credential{
			ID:        key.CredentialID,
			PublicKey: key.PublicKey,
			Transport: transports,
			Flags: webauthn.CredentialFlags{
				BackupEligible: key.BackupEligible,
				BackupState:    key.BackupState,
			},
			Authenticator: webauthn.Authenticator{
				AAGUID:    key.AAGUID,
				SignCount: key.SignCount,
			},
		})
	}
	return webAuthnUser{user: user, credentials: creds}
}

func (u webAuthnUser) WebAuthnID() []byte {
	return []byte(u.user.UserID)
}

func (u webAuthnUser) WebAuthnName() string {
	return u.user.DisplayName
}

func (u webAuthnUser) WebAuthnDisplayName() string {
	return u.user.DisplayName
}

func (u webAuthnUser) WebAuthnCredentials() []webauthn.Credential {
	return u.credentials
}

func fromWebAuthnCredential(userID string, cred *webauthn.Credential) Passkey {
	transports := make([]string, 0, len(cred.Transport))
	for _, t := range cred.Transport {
		transports = append(transports, string(t))
	}
	return Passkey{
		CredentialID:   cred.ID,
		UserID:         userID,
		PublicKey:      cred.PublicKey,
		SignCount:      cred.Authenticator.SignCount,
		Transports:     transports,
		AAGUID:         cred.Authenticator.AAGUID,
		BackupEligible: cred.Flags.BackupEligible,
		BackupState:    cred.Flags.BackupState,
	}
}
