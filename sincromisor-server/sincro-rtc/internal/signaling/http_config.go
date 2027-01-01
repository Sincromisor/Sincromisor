package signaling

import (
	"context"
	"net/http"
)

type iceServerResponse struct {
	URLs string `json:"urls"`
}

// configResponse は新規接続先、ICE設定、認証モードと、この配置で選べる会話モードを同じ応答で渡す。
type configResponse struct {
	LipSyncSource     string              `json:"lipSyncSource"`
	AuthMode          string              `json:"authMode"`
	ConversationModes []string            `json:"conversationModes"`
	OfferURL          string              `json:"offerURL"`
	CandidateURL      string              `json:"candidateURL"`
	ICEServers        []iceServerResponse `json:"iceServers"`
}

// handleConfig は起動時の配置に従う接続設定をGETで公開する。
func (s *Server) handleConfig(writer http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodGet {
		writeError(writer, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	// 配置切替後の再取得に古い候補が残らないよう、中継側にも保存させない。
	writer.Header().Set("Cache-Control", "no-store")
	writeJSON(writer, http.StatusOK, configResponse{
		LipSyncSource:     s.lipSyncSource,
		AuthMode:          s.authMode(),
		ConversationModes: s.conversationModes(request.Context()),
		OfferURL:          offerPath,
		CandidateURL:      candidatePath,
		ICEServers:        s.iceServers,
	})
}

func (s *Server) conversationModes(ctx context.Context) []string {
	modes := s.layout.ConversationModes()
	if s.translator.Available(ctx) {
		modes = append(modes, "translate")
	}
	return modes
}
