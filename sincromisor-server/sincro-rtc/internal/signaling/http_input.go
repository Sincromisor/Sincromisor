package signaling

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/google/uuid"
)

// offerRequest はinitial/updateの識別fieldについてJSON presenceとtypeをdecode後まで保持する。
// RawMessageにより、omitemptyのGo zero valueへ潰れるnull/空文字とfield省略を境界で区別する。
type offerRequest struct {
	Translate         json.RawMessage `json:"translate"`
	SDP               string          `json:"sdp"`
	Type              string          `json:"type"`
	TalkMode          string          `json:"talk_mode"`
	SessionID         json.RawMessage `json:"session_id,omitempty"`
	OfferRequestID    json.RawMessage `json:"offer_request_id"`
	OfferRevision     json.RawMessage `json:"offer_revision"`
	PreviousSessionID json.RawMessage `json:"previous_session_id,omitempty"`
}

// decodeJSON は1 MiBを超えるbody、未知field、複数JSON valueをdomain処理より先に拒否する。
// MaxBytesErrorは呼び出し側が413へ分離できるsentinelを保ち、その他の構文・型エラーは400へ委ねる。
func decodeJSON(writer http.ResponseWriter, request *http.Request, target any) error {
	request.Body = http.MaxBytesReader(writer, request.Body, maxRequestBytes)
	body, err := io.ReadAll(request.Body)
	if isMaxBytesError(err) {
		return errRequestBodyTooLarge
	}
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			return fmt.Errorf("%w: %v", errRequestBodyTooLarge, err)
		}
		return fmt.Errorf("decode json: %w", err)
	}
	var trailing any
	if err := decoder.Decode(&trailing); isMaxBytesError(err) {
		return fmt.Errorf("%w: %v", errRequestBodyTooLarge, err)
	} else if !errors.Is(err, io.EOF) {
		return errors.New("json body must contain one value")
	}
	return nil
}

func isMaxBytesError(err error) bool {
	var maxBytesErr *http.MaxBytesError
	return errors.As(err, &maxBytesErr)
}

func validUUID(value string) bool {
	parsed, err := uuid.Parse(value)
	return err == nil && strings.EqualFold(parsed.String(), value)
}

// decodeOfferIdentity は省略だけを旧形式と認め、null・片側欠落・型不正を作成前に拒否する。
// 更新Offerでは識別情報を生成せず、同じ要求IDと正数の改訂番号を必須にする。
func decodeOfferIdentity(payload offerRequest) (string, uint64, error) {
	if payload.SessionID == nil && payload.OfferRequestID == nil && payload.OfferRevision == nil {
		return uuid.NewString(), 1, nil
	}
	var requestID string
	var revision uint64
	if json.Unmarshal(payload.OfferRequestID, &requestID) != nil ||
		json.Unmarshal(payload.OfferRevision, &revision) != nil ||
		!validUUID(requestID) || revision == 0 {
		return "", 0, errors.New("invalid offer identity")
	}
	return requestID, revision, nil
}
