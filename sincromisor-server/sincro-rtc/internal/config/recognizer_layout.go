package config

import "fmt"

// RecognizerLayout は会話モードごとの認識器を定める。ゼロ値は現行の両モード配置を表す。
type RecognizerLayout struct {
	chatService string
	chatOnly    bool
}

// ParseRecognizerLayout は配布設定の識別子だけを受け付け、誤記による意図しない配置を防ぐ。
func ParseRecognizerLayout(value string) (RecognizerLayout, error) {
	switch value {
	case "current":
		return RecognizerLayout{}, nil
	case "cpu-chat":
		return RecognizerLayout{chatService: "SpeechRecognizerCPU", chatOnly: true}, nil
	case "gemma-chat":
		return RecognizerLayout{chatService: "SpeechRecognizerGemma", chatOnly: true}, nil
	case "hybrid":
		return RecognizerLayout{chatService: "SpeechRecognizerCPU"}, nil
	default:
		return RecognizerLayout{}, fmt.Errorf("unknown recognizer layout %q", value)
	}
}

// RecognizerFor は提供する会話モードのConsulサービス名を返す。
// 空文字列は割り当てなしを表す。診断モードは認識器を使わず、別に受理する。
func (layout RecognizerLayout) RecognizerFor(mode string) string {
	switch mode {
	case "chat":
		if layout.chatService != "" {
			return layout.chatService
		}
		return "SpeechRecognizer"
	case "sincro":
		if !layout.chatOnly {
			return "SpeechRecognizer"
		}
	}
	return ""
}

// ConversationModes は認識器を割り当てた会話モードだけを設定画面の表示順で返す。
func (layout RecognizerLayout) ConversationModes() []string {
	modes := []string{"chat"}
	if layout.RecognizerFor("sincro") != "" {
		modes = append(modes, "sincro")
	}
	return modes
}
