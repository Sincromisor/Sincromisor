package config

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"strings"
)

// FlagError は入力値やパスを含み得る原因から、ログに出せる定義済みの引数名を分ける。
type FlagError struct {
	Name string
	Err  error
}

// Error は呼出元向けの詳細を返す。公開ログにはNameのみを使う。
func (e *FlagError) Error() string { return e.Name + ": " + e.Err.Error() }

// Unwrap は元の失敗分類を維持する。
func (e *FlagError) Unwrap() error { return e.Err }

// PrintHelp は起動時と同じ定義から用途と既定値を表示する。外部資源は取得しない。
func PrintHelp(out io.Writer) {
	flags := newFlags(&Config{})
	flags.SetOutput(out)
	flags.PrintDefaults()
}

func newFlags(cfg *Config) *flag.FlagSet {
	flags := flag.NewFlagSet("sincro-rtc", flag.ContinueOnError)
	// 生の不正引数と複数行のusageをstderrへ出さず、失敗はmainのJSONLへ集約する。
	flags.SetOutput(io.Discard)
	flags.StringVar(&cfg.Translate.Mode, "translate-mode", "off", "translate mode: off, auto or on")
	flags.StringVar(&cfg.Translate.Host, "translator-host", "127.0.0.1", "translator fallback host")
	flags.UintVar(&cfg.Translate.Port, "translator-port", 8009, "translator fallback port")
	flags.IntVar(&cfg.ExtractorSilence.ChatMS, "extractor-chat-max-silence-ms", DefaultExtractorChatMaxSilenceMS, "Smart Turn initial silence wait in ms for chat mode (1..3000)")
	flags.IntVar(&cfg.ExtractorSilence.SincroMS, "extractor-sincro-max-silence-ms", DefaultExtractorSincroMaxSilenceMS, "Smart Turn initial silence wait in ms for sincro mode (1..3000)")
	cfg.BargeIn.Enabled = DefaultBargeInEnabled
	flags.Func("barge-in-enabled", "enable barge-in interruption in chat mode: true or false (default false)", func(value string) error {
		enabled, err := parseStrictBool(value)
		if err == nil {
			cfg.BargeIn.Enabled = enabled
		}
		return err
	})
	flags.IntVar(&cfg.BargeIn.MinSpeechMS, "barge-in-min-speech-ms", DefaultBargeInMinSpeechMS, "minimum continuous speech duration in ms for partial barge-in (0..5000)")
	cfg.PreemptiveLLM.Enabled = DefaultPreemptiveLLMEnabled
	flags.Func("preemptive-llm-enabled", "enable preemptive LLM generation in chat mode: true or false (default false)", func(value string) error {
		enabled, err := parseStrictBool(value)
		if err == nil {
			cfg.PreemptiveLLM.Enabled = enabled
		}
		return err
	})
	flags.IntVar(&cfg.PreemptiveLLM.MaxConcurrent, "preemptive-llm-max-concurrent", DefaultPreemptiveLLMMaxConcurrent, "maximum concurrent preemptive LLM attempts per process (1..16)")
	flags.IntVar(&cfg.PreemptiveLLM.PauseMS, "preemptive-llm-pause-ms", DefaultPreemptiveLLMPauseMS, "pause duration in ms after partial transcript before preemptive LLM starts (50..2000)")
	flags.StringVar(&cfg.Auth.Mode, "auth-mode", DefaultAuthMode, "authentication mode: disabled (default) or passkey")
	flags.StringVar(&cfg.Auth.RPID, "auth-rp-id", "", "WebAuthn Relying Party ID (required when auth-mode=passkey)")
	flags.StringVar(&cfg.Auth.RPName, "auth-rp-name", DefaultAuthRPName, "WebAuthn Relying Party display name")
	flags.StringVar(&cfg.Auth.RawOrigins, "auth-origins", "", "comma-separated allowed WebAuthn origins (required when auth-mode=passkey)")
	flags.StringVar(&cfg.Auth.DBPath, "auth-db-path", DefaultAuthDBPath, "SQLite database path for authentication store")
	flags.StringVar(&cfg.Auth.AgentServerURL, "auth-agent-server-url", DefaultAuthAgentServerURL, "internal agent-server base URL for admin family-memory proxy")
	flags.StringVar(&cfg.Auth.AgentAdminToken, "auth-agent-admin-token", "", "optional internal Bearer token for agent-server admin API")
	flags.StringVar(&cfg.Auth.AgentAdminTokenFile, "auth-agent-admin-token-file", DefaultAgentAdminTokenFile, "fallback file path for internal agent-server admin token")
	flags.StringVar(&cfg.HTTPAddress, "http", "127.0.0.1:8080", "HTTP listen address")
	flags.StringVar(&cfg.FrontendDir, "frontend-dir", "", "required: built frontend directory")
	flags.StringVar(&cfg.CustomCharactersDir, "custom-characters-dir", "", "optional: directory containing runtime override default.vrm")
	flags.StringVar(&cfg.STUNURL, "stun", "", "optional STUN URL")
	flags.UintVar(&cfg.MediaUDPPort, "media-udp-port", 0, "required: UDP4 port for the shared ICE mux")
	flags.StringVar(&cfg.PublicIPv4, "public-ipv4", "", "required: advertised IPv4 host candidate")
	flags.StringVar(&cfg.Interface, "interface", "", "required: network interface used for ICE candidates")
	flags.DurationVar(&cfg.GatherTimeout, "gather-timeout", defaultGatherTimeout, "ICE gathering timeout")
	// モーラを持たない合成器では受信音声だけで口形を決める。
	flags.Func("synthesizer-engine", "voicevox (default), irodori or chibi", func(value string) error {
		switch value {
		case "voicevox":
			cfg.AudioLipSync = false
		case "irodori", "chibi":
			cfg.AudioLipSync = true
		default:
			return errors.New("unknown synthesizer engine")
		}
		return nil
	})
	// 省略時はゼロ値の現行配置を使う。明示した値は待受開始前に検証する。
	flags.Func("recognizer-layout", "recognizer layout: current (default), cpu-chat, cpu-sincro or cpu-all", func(value string) error {
		layout, err := ParseRecognizerLayout(value)
		if err == nil {
			cfg.RecognizerLayout = layout
		}
		return err
	})
	flags.IntVar(&cfg.MaxSessions, "max-sessions", DefaultMaxSessions, "active session limit")
	flags.IntVar(&cfg.OfferCacheCapacity, "offer-cache-capacity", DefaultOfferCacheCapacity, "initial Offer registry limit")
	flags.DurationVar(&cfg.OfferCacheTTL, "offer-cache-ttl", DefaultOfferCacheTTL, "completed initial Offer lifetime")
	flags.StringVar(&cfg.ConsulAgentHost, "consul-agent-host", "", "Consul agent host")
	flags.UintVar(&cfg.ConsulAgentPort, "consul-agent-port", 0, "Consul agent port")
	flags.StringVar(&cfg.FallbackHost, "fallback-host", "", "Caddy fallback host for pipeline services")
	flags.UintVar(&cfg.FallbackPort, "fallback-port", 0, "Caddy fallback port for pipeline services")
	flags.StringVar(&cfg.ServiceBindHost, "service-bind-host", "", "container IPv4 registered for the HTTP service")
	flags.StringVar(&cfg.FFmpegPath, "ffmpeg", "ffmpeg", "FFmpeg executable path")
	return flags
}

// 値変換は標準のflagに委ね、失敗したときだけ登録済みの名前を記憶する。
type checkedValue struct {
	flag.Value
	name    string
	invalid *string
}

func (v checkedValue) Set(raw string) error {
	err := v.Value.Set(raw)
	if err != nil {
		*v.invalid = v.name
	}
	return err
}

func parseFlags(cfg *Config, args []string) error {
	flags := newFlags(cfg)
	flags.Usage = func() {} // ヘルプはmainが標準出力へ一度だけ書く。
	var invalid string
	flags.VisitAll(func(f *flag.Flag) {
		f.Value = checkedValue{f.Value, f.Name, &invalid}
	})
	if err := flags.Parse(args); err != nil {
		cause := fmt.Errorf("parse flags: %w", err)
		if invalid != "" {
			return &FlagError{invalid, cause}
		}
		// 値自体が省略された場合、Setには届かない。既知の名前だけを採用する。
		if name, ok := strings.CutPrefix(err.Error(), "flag needs an argument: -"); ok && flags.Lookup(name) != nil {
			return &FlagError{name, cause}
		}
		return cause
	}
	if flags.NArg() != 0 {
		return errors.New("unexpected positional arguments")
	}
	return nil
}
