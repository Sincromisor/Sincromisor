package signaling

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/oklog/ulid/v2"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/playback"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/rtc"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/signaling/offer"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate"
)

type validatedInitialOffer struct {
	requestID         string
	previousSessionID string
	translateSettings translate.Settings
}

func parseStrictULID(raw json.RawMessage) (string, bool) {
	var id string
	if json.Unmarshal(raw, &id) != nil || id == "" {
		return "", false
	}
	if _, err := ulid.ParseStrict(id); err != nil {
		return "", false
	}
	return id, true
}

func isValidOfferTalkMode(talkMode string) bool {
	switch talkMode {
	case "chat", "sincro", "echo", "playback", "translate":
		return true
	default:
		return false
	}
}

func (s *Server) validateInitialOffer(
	writer http.ResponseWriter,
	request *http.Request,
	payload offerRequest,
) (validatedInitialOffer, bool) {
	if s.state.Draining() {
		writeError(writer, http.StatusServiceUnavailable, "Server is draining.")
		return validatedInitialOffer{}, false
	}
	if len(payload.SDP) > maxSDPBytes {
		writeError(writer, http.StatusRequestEntityTooLarge, "Offer SDP is too large.")
		return validatedInitialOffer{}, false
	}
	if payload.SDP == "" || payload.Type != "offer" || !isValidOfferTalkMode(payload.TalkMode) {
		writeError(writer, http.StatusBadRequest, "Invalid offer fields.")
		return validatedInitialOffer{}, false
	}
	requestID, revision, identityErr := decodeOfferIdentity(payload)
	if identityErr != nil || revision != 1 {
		writeError(writer, http.StatusBadRequest, "Invalid initial offer identity.")
		return validatedInitialOffer{}, false
	}
	previousSessionID := ""
	if payload.PreviousSessionID != nil {
		var ok bool
		previousSessionID, ok = parseStrictULID(payload.PreviousSessionID)
		if !ok {
			writeError(writer, http.StatusBadRequest, "Invalid previous_session_id.")
			return validatedInitialOffer{}, false
		}
	}
	// 新規会話だけを配置で制限する。既存セッションの更新は元のモードとの照合に委ねる。
	var settings translate.Settings
	if payload.TalkMode == "translate" {
		var err error
		settings, err = translate.ParseSettings(payload.Translate)
		if err != nil {
			writeError(writer, http.StatusBadRequest, "Invalid translate settings.")
			return validatedInitialOffer{}, false
		}
		if !s.translator.Available(request.Context()) {
			writeError(writer, http.StatusUnprocessableEntity, "Translate unavailable. Available modes: "+strings.Join(s.layout.ConversationModes(), ", "))
			return validatedInitialOffer{}, false
		}
	}
	if payload.TalkMode != "translate" && payload.TalkMode != "echo" && payload.TalkMode != "playback" && s.layout.RecognizerFor(payload.TalkMode) == "" {
		reason := "この配置では「キャラクターになる」を利用できません。「キャラクターと話す」を選んでください。"
		if payload.TalkMode == "chat" {
			reason = "この構成では「キャラクターと話す」は利用できません。「キャラクターになる」を選んでください。"
		}
		writeError(writer, http.StatusUnprocessableEntity, reason)
		return validatedInitialOffer{}, false
	}
	return validatedInitialOffer{
		requestID:         requestID,
		previousSessionID: previousSessionID,
		translateSettings: settings,
	}, true
}

func (s *Server) writeOfferResolveError(writer http.ResponseWriter, err error) {
	// ownerのtyped failureをretry可否が異なるHTTP statusへ一度だけ変換し、失敗結果はcacheしない。
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		writeError(writer, http.StatusGatewayTimeout, "ICE candidate gathering timed out.")
	case errors.Is(err, offer.ErrOfferConflict):
		writeError(writer, http.StatusConflict, "Offer request ID conflicts with another offer.")
	case errors.Is(err, offer.ErrOfferGone):
		writeError(writer, http.StatusGone, "Offer session is closed.")
	case errors.Is(err, offer.ErrOfferCapacity), errors.Is(err, rtc.ErrSessionCapacity):
		writeError(writer, http.StatusTooManyRequests, "Too many requests.")
	case errors.Is(err, rtc.ErrSessionPanic):
		writeError(writer, http.StatusInternalServerError, "Internal server error.")
	case errors.Is(err, playback.ErrUnavailable):
		writeError(writer, http.StatusUnprocessableEntity, "Playback material is unavailable.")
	default:
		s.logger.Warn("offer rejected", "reason", "offer_error")
		writeError(writer, http.StatusBadRequest, "Invalid offer SDP.")
	}
}

// handleOffer はsession_id presenceでinitial registryとupdate transactionを排他的にroutingする。
//
// initialだけがPreviousSessionIDとrevision 1を許可し、updateはstrict ULIDを検証して専用handlerへ渡す。
// update失敗をinitial Session作成へfallbackせず、両経路のsize/schema validationをresource作成前に行う。
// draining中もupdateは既存session操作へroutingするが、新規initial Offerはregistry ownerを作る前に503で拒否する。
func (s *Server) handleOffer(writer http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		writeError(writer, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	owner, ok := s.authorizeSignalingRequest(writer, request)
	if !ok {
		return
	}
	var payload offerRequest
	if err := decodeJSON(writer, request, &payload); err != nil {
		if errors.Is(err, errRequestBodyTooLarge) {
			writeError(writer, http.StatusRequestEntityTooLarge, "Offer body is too large.")
			return
		}
		writeError(writer, http.StatusBadRequest, "Malformed offer JSON.")
		return
	}
	if payload.Translate != nil && (payload.SessionID != nil || payload.TalkMode != "translate") {
		writeError(writer, http.StatusBadRequest, "Invalid translate settings.")
		return
	}
	if payload.SessionID != nil {
		sessionID, ok := parseStrictULID(payload.SessionID)
		if !ok {
			writeError(writer, http.StatusBadRequest, "Invalid session_id.")
			return
		}
		ownerUserID := ""
		if s.authEnabled() {
			ownerUserID = owner.UserID
		}
		s.withSessionMutation(sessionID, func() {
			s.handleUpdateOffer(writer, request, payload, sessionID, ownerUserID)
		})
		return
	}
	validated, ok := s.validateInitialOffer(writer, request, payload)
	if !ok {
		return
	}
	if s.authEnabled() && !isTalkModeAuthorized(owner.Role, payload.TalkMode) {
		writeError(writer, http.StatusForbidden, "Insufficient role for requested talk_mode.")
		return
	}
	fingerprintInput := []byte(payload.SDP)
	if s.authEnabled() {
		// 別ユーザーによる同一offer_request_id/SDPの衝突でAnswerが漏洩しないよう所有者IDを指紋へ含める。
		fingerprintInput = append([]byte(owner.UserID+"\x00"), fingerprintInput...)
	}
	// Session admissionより先にregistryへ登録し、SDPと初回設定をUUIDへSHA-256で結び付ける。
	answer, err := s.offers.Resolve(request.Context(), validated.requestID, fingerprintInput, rtc.Offer{
		SDP:            payload.SDP,
		Type:           payload.Type,
		TalkMode:       payload.TalkMode,
		OfferRequestID: validated.requestID,
		Translate:      validated.translateSettings,
		Owner:          owner,
	})
	if err != nil {
		s.writeOfferResolveError(writer, err)
		return
	}
	s.logger.Info("offer answered", "session_id", answer.SessionID, "count", s.sessions.Count())
	if validated.previousSessionID != "" {
		s.logger.Info("initial offer replaced session", "session_id", answer.SessionID, "stage", "session_replacement")
	}
	if s.gpuNotifier != nil {
		// Offer応答を待たせず、選択モードに応じた下流GPU先読み復帰と協調退避を非同期通知する。
		s.gpuNotifier.NotifyOfferAccepted(payload.TalkMode)
	}
	writeJSON(writer, http.StatusOK, answer)
}
