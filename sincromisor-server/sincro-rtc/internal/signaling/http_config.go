package signaling

import "net/http"

type iceServerResponse struct {
	URLs string `json:"urls"`
}

// configResponse は新規接続先、ICE設定と、この配置で選べる会話モードを同じ応答で渡す。
type configResponse struct {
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
		ConversationModes: s.layout.ConversationModes(),
		OfferURL:          offerPath,
		CandidateURL:      candidatePath,
		ICEServers:        s.iceServers,
	})
}
