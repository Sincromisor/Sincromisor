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
		var sessionID string
		if json.Unmarshal(payload.SessionID, &sessionID) != nil || sessionID == "" {
			writeError(writer, http.StatusBadRequest, "Invalid session_id.")
			return
		}
		if _, err := ulid.ParseStrict(sessionID); err != nil {
			writeError(writer, http.StatusBadRequest, "Invalid session_id.")
			return
		}
		s.withSessionMutation(sessionID, func() {
			s.handleUpdateOffer(writer, request, payload, sessionID)
		})
		return
	}
	if s.state.Draining() {
		writeError(writer, http.StatusServiceUnavailable, "Server is draining.")
		return
	}
	if len(payload.SDP) > maxSDPBytes {
		writeError(writer, http.StatusRequestEntityTooLarge, "Offer SDP is too large.")
		return
	}
	if payload.SDP == "" || payload.Type != "offer" ||
		(payload.TalkMode != "chat" && payload.TalkMode != "sincro" && payload.TalkMode != "echo" && payload.TalkMode != "playback" && payload.TalkMode != "translate") {
		writeError(writer, http.StatusBadRequest, "Invalid offer fields.")
		return
	}
	requestID, revision, identityErr := decodeOfferIdentity(payload)
	if identityErr != nil || revision != 1 {
		writeError(writer, http.StatusBadRequest, "Invalid initial offer identity.")
		return
	}
	previousSessionID := ""
	if payload.PreviousSessionID != nil {
		if err := json.Unmarshal(payload.PreviousSessionID, &previousSessionID); err != nil ||
			previousSessionID == "" {
			writeError(writer, http.StatusBadRequest, "Invalid previous_session_id.")
			return
		}
		if _, err := ulid.ParseStrict(previousSessionID); err != nil {
			writeError(writer, http.StatusBadRequest, "Invalid previous_session_id.")
			return
		}
	}
	// 新規会話だけを配置で制限する。既存セッションの更新は元のモードとの照合に委ねる。
	var settings translate.Settings
	if payload.TalkMode == "translate" {
		var err error
		settings, err = translate.ParseSettings(payload.Translate)
		if err != nil {
			writeError(writer, http.StatusBadRequest, "Invalid translate settings.")
			return
		}
		if !s.translator.Available(request.Context()) {
			writeError(writer, http.StatusUnprocessableEntity, "Translate unavailable. Available modes: "+strings.Join(s.layout.ConversationModes(), ", "))
			return
		}
	}
	if payload.TalkMode != "translate" && payload.TalkMode != "echo" && payload.TalkMode != "playback" && s.layout.RecognizerFor(payload.TalkMode) == "" {
		writeError(writer, http.StatusUnprocessableEntity, "この配置では「キャラクターになる」を利用できません。「キャラクターと話す」を選んでください。")
		return
	}
	// Session admissionより先にregistryへ登録し、SDPと初回設定をUUIDへSHA-256で結び付ける。
	answer, err := s.offers.Resolve(request.Context(), requestID, []byte(payload.SDP), rtc.Offer{
		SDP: payload.SDP, Type: payload.Type, TalkMode: payload.TalkMode,
		OfferRequestID: requestID, Translate: settings,
	})
	if err != nil {
		// ownerのtyped failureをretry可否が異なるHTTP statusへ一度だけ変換し、失敗結果はcacheしない。
		switch {
		case errors.Is(err, context.DeadlineExceeded):
			writeError(writer, http.StatusGatewayTimeout, "ICE candidate gathering timed out.")
			return
		case errors.Is(err, offer.ErrOfferConflict):
			writeError(writer, http.StatusConflict, "Offer request ID conflicts with another offer.")
			return
		case errors.Is(err, offer.ErrOfferGone):
			writeError(writer, http.StatusGone, "Offer session is closed.")
			return
		case errors.Is(err, offer.ErrOfferCapacity), errors.Is(err, rtc.ErrSessionCapacity):
			writeError(writer, http.StatusTooManyRequests, "Too many requests.")
			return
		case errors.Is(err, rtc.ErrSessionPanic):
			writeError(writer, http.StatusInternalServerError, "Internal server error.")
			return
		case errors.Is(err, playback.ErrUnavailable):
			writeError(writer, http.StatusUnprocessableEntity, "Playback material is unavailable.")
			return
		}
		s.logger.Warn("offer rejected", "reason", "offer_error")
		writeError(writer, http.StatusBadRequest, "Invalid offer SDP.")
		return
	}
	s.logger.Info("offer answered",
		"session_id", answer.SessionID,
		"count", s.sessions.Count(),
	)
	if previousSessionID != "" {
		s.logger.Info("initial offer replaced session",
			"session_id", answer.SessionID,
			"stage", "session_replacement",
		)
	}
	if s.gpuNotifier != nil {
		// Offer応答を待たせず、選択モードに応じた下流GPU先読み復帰と協調退避を非同期通知する。
		s.gpuNotifier.NotifyOfferAccepted(payload.TalkMode)
	}
	writeJSON(writer, http.StatusOK, answer)
}
