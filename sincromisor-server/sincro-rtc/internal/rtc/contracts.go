package rtc

import "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate"

// DefaultLocalOwner は認証無効（SINCRO_AUTH_MODE=disabled）時にRTCセッションへ固定する既定話者である。
var DefaultLocalOwner = SessionOwner{
	UserID:      "local-default",
	DisplayName: "",
	Role:        "member",
}

// SessionOwner は初回Offer受理時に検証済みセッションから確定し、セッション終了まで不変に保持する所有者情報である。
type SessionOwner struct {
	UserID      string
	DisplayName string
	Role        string
}

// Offer はFrontendのinitial OfferをPion session作成境界へ渡す。
//
// OfferRequestIDはcanonical UUID、Typeはoffer、TalkModeはchat/sincro/echo/playback/translateでなければCreateが拒否する。
// 成功時は新しいPeerConnectionとモード別の処理経路を所有するSessionを作り、OnClosedは全resource join後に呼ぶ。
type Offer struct {
	Translate      translate.Settings
	SDP            string
	Type           string
	TalkMode       string
	OfferRequestID string
	// Owner は初回Offer受理時に確定した認証済み利用者情報である。UserIDが空の場合はDefaultLocalOwnerを使う。
	Owner SessionOwner
	// OnClosedはSessionの全resource join後にserver発行IDを通知し、cached Answerを有限tombstoneへ変換する。
	OnClosed func(string)
}

// Answer はcandidate収集済みSDP、server発行ULID、accepted Offer revisionをHTTP境界へ返す。
type Answer struct {
	SDP       string `json:"sdp"`
	Type      string `json:"type"`
	SessionID string `json:"session_id"`
	Revision  uint64 `json:"offer_revision"`
}

// UpdateOffer は既存Sessionへ適用するstrictly-next ICE restart Offer identityを表す。
//
// initialと同じOfferRequestID、保存済みTalkMode、current+1のRevisionを要求する。同revision retryは
// 同一SDPだけがcache済みAnswerを得て、identity競合はPeerConnectionを変更せず拒否される。
// OwnerUserIDが非空の場合は、セッション作成時の所有者UserIDと一致しなければErrSessionForbiddenで拒否する。
type UpdateOffer struct {
	SDP            string
	Type           string
	TalkMode       string
	SessionID      string
	OfferRequestID string
	Revision       uint64
	OwnerUserID    string
}

// Candidate はFrontendのTrickle ICE candidateをwire bytesのままrevision transactionへ渡す。
//
// *Candidate自体のnilは`candidate: null`のend-of-candidatesである。optional pointerのnilは
// missing/nullを同一視し、dedupe前に文字列をtrimまたはcase変換しない。
type Candidate struct {
	Candidate        string  `json:"candidate"`
	SDPMid           *string `json:"sdpMid,omitempty"`
	SDPMLineIndex    *uint16 `json:"sdpMLineIndex,omitempty"`
	UsernameFragment *string `json:"usernameFragment,omitempty"`
}
