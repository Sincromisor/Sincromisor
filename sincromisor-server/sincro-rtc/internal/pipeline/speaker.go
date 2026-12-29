package pipeline

import "errors"

// DefaultSpeakerIdentity は認証無効（SINCRO_AUTH_MODE=disabled）時に用いる既定話者情報である。
var DefaultSpeakerIdentity = SpeakerIdentity{
	UserID:      "local-default",
	DisplayName: "",
	Role:        "member",
}

// SpeakerIdentity はRTCセッションへ固定された認証済み話者の識別子・表示名・ロールを保持する。
type SpeakerIdentity struct {
	UserID      string
	DisplayName string
	Role        string
}

func normalizeSpeakerIdentity(speaker SpeakerIdentity) (SpeakerIdentity, error) {
	if speaker.UserID == "" && speaker.DisplayName == "" && speaker.Role == "" {
		return DefaultSpeakerIdentity, nil
	}
	if speaker.UserID == "" {
		speaker.UserID = DefaultSpeakerIdentity.UserID
	}
	if speaker.Role == "" {
		speaker.Role = DefaultSpeakerIdentity.Role
	}
	switch speaker.Role {
	case "admin", "member", "guest":
		return speaker, nil
	default:
		return SpeakerIdentity{}, errors.New("speaker role must be admin, member, or guest")
	}
}

// ConfigureSpeaker はStart前に認証済み話者ID・表示名・ロールをCoordinatorへ固定する。
// 未設定時は既定ローカル話者（local-default / "" / member）を用いる。
func (c *Coordinator) ConfigureSpeaker(speaker SpeakerIdentity) error {
	normalized, err := normalizeSpeakerIdentity(speaker)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.started {
		return errors.New("speaker identity cannot change after start")
	}
	c.speaker = normalized
	return nil
}

func (c *Coordinator) speakerIdentity() SpeakerIdentity {
	if c.speaker.UserID == "" {
		return DefaultSpeakerIdentity
	}
	return c.speaker
}
