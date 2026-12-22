// Package translate はRTCセッション専用の翻訳サービス接続を扱う。
package translate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

// Resolver は提供判定と接続時のConsul探索を管理する。
type Resolver struct{ Config config.Config }

// Available は配置の提供可否を短い期限内で確認する。
func (r Resolver) Available(ctx context.Context) bool {
	switch r.Config.Translate.Mode {
	case "on":
		return true
	case "auto":
		_, err := r.Resolve(ctx)
		return err == nil
	default:
		return false
	}
}

// Resolve は正常なインスタンスのWebSocket URLを返す。
func (r Resolver) Resolve(ctx context.Context) (string, error) {
	cfg := r.Config
	unavailable := errors.New("translator_unavailable")
	if cfg.Translate.Mode != "on" && cfg.Translate.Mode != "auto" {
		return "", unavailable
	}
	if cfg.ConsulAgentHost == "" {
		if cfg.Translate.Mode != "on" {
			return "", unavailable
		}
		return endpoint(cfg.Translate.Host, int(cfg.Translate.Port)), nil
	}
	ctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+net.JoinHostPort(cfg.ConsulAgentHost, fmt.Sprint(cfg.ConsulAgentPort))+"/v1/health/service/SpeechTranslator?passing=true", nil)
	if err != nil {
		return "", unavailable
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return "", unavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", unavailable
	}
	var entries []struct {
		Service struct {
			Address string
			Port    int
		}
		Node struct{ Address string }
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&entries) != nil {
		return "", unavailable
	}
	for _, e := range entries {
		host := e.Service.Address
		if host == "" {
			host = e.Node.Address
		}
		if host != "" && e.Service.Port > 0 && e.Service.Port <= 65535 {
			return endpoint(host, e.Service.Port), nil
		}
	}
	return "", unavailable
}
func endpoint(host string, port int) string {
	return "ws://" + net.JoinHostPort(strings.Trim(host, "[]"), fmt.Sprint(port)) + "/api/v1/SpeechTranslator/translate"
}

// ResolveHTTPOrigin は正常な翻訳インスタンスのHTTPオリジン（http://host:port）を返す。
// 内部の先読み復帰・協調退避ヒント送信でWebSocket探索と同じ設定・Consul経路を再利用する。
func (r Resolver) ResolveHTTPOrigin(ctx context.Context) (string, error) {
	wsURL, err := r.Resolve(ctx)
	if err != nil {
		return "", err
	}
	parsed, err := url.Parse(wsURL)
	if err != nil || parsed.Host == "" {
		return "", errors.New("translator_unavailable")
	}
	scheme := "http"
	if parsed.Scheme == "wss" {
		scheme = "https"
	}
	return scheme + "://" + parsed.Host, nil
}
