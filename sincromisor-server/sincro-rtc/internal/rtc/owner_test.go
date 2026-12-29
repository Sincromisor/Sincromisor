package rtc

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/pion/webrtc/v4"
)

func TestManagerEnforcesSessionOwnershipOnUpdateAndCandidate(t *testing.T) {
	manager, session := newManagedLifecycleSession(t, &fakeClock{}, blockingPipelineFactory{})
	owner := SessionOwner{UserID: "user-alice", DisplayName: "Alice", Role: "member"}
	session.owner = owner
	session.lifecycle.mu.Lock()
	session.lifecycle.state = stateRunning
	session.lifecycle.mu.Unlock()
	session.revision = newRevisionState(
		uuid.MustParse(rtcTestOfferRequestID),
		"offer-1",
		Answer{SDP: "answer-1", SessionID: session.id, Revision: 1},
	)
	session.candidateApplier = func(webrtc.ICECandidateInit) error { return nil }
	session.negotiateUpdate = func(_ context.Context, _ string) (webrtc.SessionDescription, bool, error) {
		return webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: "answer-2"}, true, nil
	}

	if session.Owner() != owner {
		t.Fatalf("session.Owner() = %+v, want %+v", session.Owner(), owner)
	}

	// 別ユーザーからの更新 Offer は ErrSessionForbidden。
	_, err := manager.Update(context.Background(), UpdateOffer{
		SDP:            "offer-2",
		Type:           "offer",
		TalkMode:       "chat",
		SessionID:      session.id,
		OfferRequestID: rtcTestOfferRequestID,
		Revision:       2,
		OwnerUserID:    "user-bob",
	})
	if !errors.Is(err, ErrSessionForbidden) {
		t.Fatalf("Update(other user) error = %v, want ErrSessionForbidden", err)
	}

	// 別ユーザーからの Candidate も ErrSessionForbidden。
	_, err = manager.AddCandidateForOwner(session.id, "user-bob", 1, nil)
	if !errors.Is(err, ErrSessionForbidden) {
		t.Fatalf("AddCandidateForOwner(other user) error = %v, want ErrSessionForbidden", err)
	}

	// 本人の Candidate と更新 Offer は受理される。
	if _, err := manager.AddCandidateForOwner(session.id, "user-alice", 1, nil); err != nil {
		t.Fatalf("AddCandidateForOwner(owner) error = %v", err)
	}
	ans, err := manager.Update(context.Background(), UpdateOffer{
		SDP:            "offer-2",
		Type:           "offer",
		TalkMode:       "chat",
		SessionID:      session.id,
		OfferRequestID: rtcTestOfferRequestID,
		Revision:       2,
		OwnerUserID:    "user-alice",
	})
	if err != nil || ans.Revision != 2 {
		t.Fatalf("Update(owner) = (%+v, %v), want revision 2", ans, err)
	}
}
