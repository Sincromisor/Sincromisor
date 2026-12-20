package rtc

import (
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"

	inputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/input"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/observability"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline"
)

type panicRTCInputObserver struct{}

func (panicRTCInputObserver) ObserveInputEvent(inputmedia.InputEvent) {
	panic("observer failed")
}

func TestDisconnectedNaturalRecoveryCancelsGrace(t *testing.T) {
	clock := &fakeClock{}
	_, session := newManagedLifecycleSession(t, clock, blockingPipelineFactory{})
	session.lifecycle.state = stateRunning

	session.handleICEConnectionState(webrtc.ICEConnectionStateDisconnected)
	if got := clock.duration(0); got != disconnectGraceTimeout {
		t.Fatalf("grace duration = %v, want %v", got, disconnectGraceTimeout)
	}
	session.handleICEConnectionState(webrtc.ICEConnectionStateConnected)
	if !clock.timer(0).isStopped() {
		t.Fatal("natural recovery did not stop disconnect grace")
	}
	if session.lifecycle.recovery != recoveryNone {
		t.Fatalf("recovery phase = %s, want none", session.lifecycle.recovery)
	}
}

func TestRecoveryDeadlineDoesNotReplaceMediaReadinessDeadline(t *testing.T) {
	clock := &fakeClock{}
	_, session := newManagedLifecycleSession(t, clock, blockingPipelineFactory{})
	if err := session.answerReady(); err != nil {
		t.Fatalf("answerReady() error = %v", err)
	}
	session.transportReady()
	mediaTimer := clock.timer(1)

	session.handleICEConnectionState(webrtc.ICEConnectionStateDisconnected)
	if mediaTimer.isStopped() {
		t.Fatal("disconnect grace replaced media readiness deadline")
	}
	session.handleICEConnectionState(webrtc.ICEConnectionStateConnected)
	if mediaTimer.isStopped() {
		t.Fatal("natural ICE recovery canceled media readiness deadline")
	}
}

func TestDisconnectedGraceThenRestartDeadlineCloses(t *testing.T) {
	clock := &fakeClock{}
	manager, session := newManagedLifecycleSession(t, clock, blockingPipelineFactory{})
	session.lifecycle.state = stateRunning

	session.handleICEConnectionState(webrtc.ICEConnectionStateDisconnected)
	clock.timer(0).fire()
	if got := clock.duration(1); got != restartDeadlineTimeout {
		t.Fatalf("restart duration = %v, want %v", got, restartDeadlineTimeout)
	}
	clock.timer(1).fire()
	waitSessionDone(t, session)
	assertClosedSession(t, manager, session, "ice_restart_timeout")
}

func TestDisconnectGraceExpiryRecordsDedicatedDeadlineExactlyOnce(t *testing.T) {
	clock := &fakeClock{}
	_, session := newManagedLifecycleSession(t, clock, blockingPipelineFactory{})
	recorder := &recordingRTCRecorder{Recorder: observability.Discard()}
	session.recorder = recorder
	session.lifecycle.state = stateRunning

	session.handleICEConnectionState(webrtc.ICEConnectionStateDisconnected)
	clock.timer(0).fire()
	clock.timer(0).fire()

	recorder.mu.Lock()
	defer recorder.mu.Unlock()
	if recorder.deadlines["disconnect_grace"] != 1 || recorder.deadlines["restart"] != 0 {
		t.Fatalf(
			"deadline metrics = %v, want disconnect_grace=1 and restart=0 before restart expiry",
			recorder.deadlines,
		)
	}
}

func TestFailedDeadlineRequiresSuccessfulUpdateCancellation(t *testing.T) {
	clock := &fakeClock{}
	_, session := newManagedLifecycleSession(t, clock, blockingPipelineFactory{})
	session.lifecycle.state = stateRunning

	session.handleICEConnectionState(webrtc.ICEConnectionStateFailed)
	if got := clock.duration(0); got != restartDeadlineTimeout {
		t.Fatalf("restart duration = %v, want %v", got, restartDeadlineTimeout)
	}
	session.handleICEConnectionState(webrtc.ICEConnectionStateConnected)
	if clock.timer(0).isStopped() {
		t.Fatal("connected callback canceled restart deadline before update success")
	}
	session.revision = newRevisionState(
		uuid.MustParse(rtcTestOfferRequestID), "offer-1", Answer{Revision: 1},
	)
	if !session.commitUpdate(2, "offer-2", Answer{Revision: 2}) {
		t.Fatal("active update commit was rejected")
	}
	if !clock.timer(0).isStopped() || session.lifecycle.recovery != recoveryNone {
		t.Fatal("successful update did not cancel restart deadline")
	}
}

func TestRestartDeadlineAndCloseRaceConverges(t *testing.T) {
	for range 50 {
		clock := &fakeClock{}
		_, session := newManagedLifecycleSession(t, clock, blockingPipelineFactory{})
		session.lifecycle.state = stateRunning
		session.handleICEConnectionState(webrtc.ICEConnectionStateFailed)

		var wait sync.WaitGroup
		wait.Add(2)
		go func() {
			defer wait.Done()
			clock.timer(0).fire()
		}()
		go func() {
			defer wait.Done()
			_ = session.Close("concurrent_close")
		}()
		wait.Wait()
		waitSessionDone(t, session)
		if session.lifecycle.state != stateClosed {
			t.Fatalf("race state = %s, want closed", session.lifecycle.state)
		}
	}
}
func TestInputObserverPanicClosesAndJoinsSession(t *testing.T) {
	closed := make(chan string, 1)
	coordinator, err := pipeline.NewCoordinator(blockingPipelineFactory{}, testLogger())
	if err != nil {
		t.Fatalf("NewCoordinator() error = %v", err)
	}
	session, err := newSession(sessionBuildParams{
		id:            "observer-panic-session",
		talkMode:      "chat",
		configuration: webrtc.Configuration{},
		coordinator:   coordinator,
		synthDecoder:  testSynthDecoder(t),
		inputObserver: panicRTCInputObserver{},
		clock:         SystemClock{},
		logger:        testLogger(),
		onClosed:      func(sessionID string) { closed <- sessionID },
	})
	if err != nil {
		t.Fatalf("newSession() error = %v", err)
	}
	session.wg.Add(1)
	session.startInbound(&singlePacketReader{packet: &rtp.Packet{
		Header: rtp.Header{SSRC: 1},
	}})
	select {
	case sessionID := <-closed:
		if sessionID != "observer-panic-session" {
			t.Fatalf("closed session = %q, want observer-panic-session", sessionID)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("observer panic did not close and join session")
	}
	<-session.done
}

func TestPreviousRecoveryDeadlineCannotExpireNextAttempt(t *testing.T) {
	clock := &fakeClock{}
	manager, session := newManagedLifecycleSession(t, clock, blockingPipelineFactory{})
	session.lifecycle.state = stateRunning
	session.revision = newRevisionState(uuid.MustParse(rtcTestOfferRequestID), "offer-1", Answer{Revision: 1})
	session.handleICEConnectionState(webrtc.ICEConnectionStateDisconnected)
	oldGrace := clock.timer(0).callback
	session.handleICEConnectionState(webrtc.ICEConnectionStateConnected)
	session.handleICEConnectionState(webrtc.ICEConnectionStateDisconnected)
	// Stopと競合して発火し、状態ロックを取るのが遅れた期限を先に実行する。
	oldGrace()
	if session.lifecycle.recovery != recoveryGrace {
		t.Fatal("previous grace ended the current grace")
	}
	clock.timer(1).fire()
	if session.lifecycle.recovery != recoveryNeedsRestart {
		t.Fatal("current grace did not expire")
	}
	oldRestart := clock.timer(2).callback
	if !session.commitUpdate(2, "offer-2", Answer{Revision: 2}) {
		t.Fatal("update rejected")
	}
	session.handleICEConnectionState(webrtc.ICEConnectionStateFailed)
	oldRestart()
	if session.lifecycle.state != stateRunning {
		t.Fatal("previous restart deadline closed the session")
	}
	clock.timer(3).fire()
	waitSessionDone(t, session)
	assertClosedSession(t, manager, session, "ice_restart_timeout")
}
