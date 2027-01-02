// Package schema は配布例と同じ変数の配置、既定値、単項目の制約を管理する。
package schema

import (
	"fmt"
	"math"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Files は Compose の読み込み順。先頭の .env が分割ファイルより優先される。
var Files = []string{".env", "chat.env", "speech.env", "auth-logging.env", "secrets.env", "distributed.env", "advanced.env"}

// Field は出力先と、未指定時に検証や診断で使う実効値を表す。
type Field struct{ File, Default, Kind string }

// Values はファイル由来の明示値を保持し、未指定と明示的な空文字を区別する。
type Values map[string]string

// Get は省略した設定だけを配布時の既定値で補う。
func (v Values) Get(key string) string {
	if x, ok := v[key]; ok {
		return x
	}
	return Fields[key].Default
}

// Has はプロファイルから担当機能を判定する。軽量構成には保存・監視を含めない。
func (v Values) Has(role string) bool {
	p := strings.Split(v.Get("COMPOSE_PROFILES"), ",")
	has := func(s string) bool { return slices.Contains(p, s) }
	if has(role) {
		return true
	}
	switch role {
	case "backend", "rtc", "frontend":
		return has("full") || has("chat-lite") || has("sincro-lite")
	case "extractor", "recognizer", "processor", "synthesizer":
		return v.Has("backend")
	case "logs":
		return has("full")
	case "chat":
		return has("chat-lite")
	}
	return false
}

// Secret は従来のトークンと独自の認証設定もマニフェストや差分から除外する。
func Secret(k string) bool {
	k = strings.ToUpper(k)
	if f, ok := Fields[k]; ok {
		return f.File == "secrets.env"
	}
	return private.MatchString(k)
}

var private = regexp.MustCompile(`(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|KEY|AUTHORIZATION)(_|$)`)
var keyName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)

// HTTPURL は認証情報を埋め込まずに利用できる HTTP(S) の絶対 URL だけを許す。
func HTTPURL(x string) bool {
	u, err := url.Parse(x)
	return err == nil && u.Hostname() != "" && u.User == nil && (u.Scheme == "https" || u.Scheme == "http")
}

// Check は環境ファイルに書けないキー・値と既知の型違反を値を表示せずに報告する。
func Check(k, x string) error {
	if !keyName.MatchString(k) || strings.ContainsRune(x, 0) {
		return fmt.Errorf("環境変数名または値が不正です")
	}
	f, known := Fields[k]
	ok := true
	switch f.Kind {
	case "port", "int", "positive":
		n, err := strconv.Atoi(x)
		ok = err == nil && n >= 0 && (f.Kind == "int" || n > 0) && (f.Kind != "port" || n <= 65535)
	case "float":
		n, err := strconv.ParseFloat(x, 64)
		ok = err == nil && n >= 0 && !math.IsInf(n, 0) && (k != "SINCRO_EXTRACTOR_VAD_START_THRESHOLD" || n <= 1)
	case "bool":
		ok = x == "true" || x == "false"
	case "ipv4":
		a, err := netip.ParseAddr(x)
		ok = err == nil && a.Is4()
	case "subnet":
		a, err := netip.ParsePrefix(x)
		ok = err == nil && a.Addr().Is4()
	case "url":
		ok = x == "" || HTTPURL(x)
	case "string", "":
		if !known && strings.Contains(x, "://") {
			u, err := url.Parse(x)
			ok = err == nil && u.User == nil
		}
	default:
		ok = slices.Contains(strings.Split(f.Kind, "|"), x)
	}
	if !ok {
		return fmt.Errorf("%s の形式を確認してください (%s)", k, f.Kind)
	}
	return nil
}
