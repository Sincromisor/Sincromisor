// Package model は配備の意図を保持し、共通設定とノード固有設定を分離する。
package model

import (
	"bytes"
	"errors"
	"fmt"
	"go.yaml.in/yaml/v3"
	"io"
	"os"
	"sincromisor/config/internal/schema"
	"slices"
	"strings"
)

// Path はリポジトリルートを基準にしたマニフェストの位置。
const Path = "sincromisor.yaml"

// Manifest は秘密値を持たない。共通設定は参加時に一括置換する。
type Manifest struct {
	Mode      string        `yaml:"mode"`
	Preset    string        `yaml:"preset"`
	Node      Node          `yaml:"node,omitempty"`
	Cluster   schema.Values `yaml:"cluster,omitempty"`
	Features  schema.Values `yaml:"features,omitempty"`
	Overrides schema.Values `yaml:"overrides,omitempty"`
}

// Node は同期後も維持するホスト識別子、担当機能と公開設定。
type Node struct {
	Name         string        `yaml:"name,omitempty"`
	IP           string        `yaml:"manage_ip,omitempty"`
	Capabilities []string      `yaml:"capabilities,omitempty"`
	Access       schema.Values `yaml:"access,omitempty"`
}

// Roles はプロファイルとして利用者が選択できる機能。
var Roles = strings.Fields("rtc backend extractor recognizer processor synthesizer chat translate analyzer s3 logs frontend")

// Shared は参加情報で配布を許す設定名を限定する。
var Shared = strings.Fields("consul_server_host recognizer_layout llm_engine synthesizer_engine chat_backend recognizer_storage synthesizer_cache_policy auth_agent_server_url s3_host")

// New は YAML の省略可能なマップを編集可能な状態で初期化する。
func New() Manifest {
	return Manifest{Mode: "standalone", Preset: "standard", Node: Node{Access: schema.Values{}}, Cluster: schema.Values{}, Features: schema.Values{}, Overrides: schema.Values{}}
}

// Load は誤記や複数文書を拒否し、解析エラーに入力内容を混ぜない。
func Load() (Manifest, error) {
	m := New()
	data, err := os.ReadFile(Path)
	if err != nil {
		return m, err
	}
	d := yaml.NewDecoder(bytes.NewReader(data))
	d.KnownFields(true)
	if d.Decode(&m) != nil || d.Decode(new(any)) != io.EOF {
		return m, errors.New("sincromisor.yaml の形式が不正です")
	}
	return m, m.Check()
}

// Check は担当機能と設定の所有範囲を検査し、秘密値の持ち込みを防ぐ。
func (m Manifest) Check() error {
	if !slices.Contains([]string{"standalone", "primary", "member"}, m.Mode) || !slices.Contains([]string{"standard", "chat-lite", "sincro-lite"}, m.Preset) {
		return errors.New("mode または preset が不正です")
	}
	if m.Mode != "standalone" && (m.Preset != "standard" || m.Node.Name == "" || m.Node.IP == "") {
		return errors.New("分散構成には standard と node.name、manage_ip が必要です")
	}
	if m.Mode == "member" && len(m.Node.Capabilities) == 0 {
		return errors.New("子の担当機能を指定してください")
	}
	for _, r := range m.Node.Capabilities {
		if !slices.Contains(Roles, r) {
			return errors.New("未知の担当機能です")
		}
	}
	for k := range m.Cluster {
		if !slices.Contains(Shared, k) {
			return errors.New("cluster に未対応の設定があります")
		}
	}
	for k := range m.Node.Access {
		if !slices.Contains(strings.Fields("management pion_public_ipv4 pion_media_bind_host pion_media_udp_port frontend_bind_host"), k) {
			return errors.New("node.access の設定名が不正です")
		}
	}
	for _, group := range []schema.Values{m.Features, m.Overrides, m.Node.Access, m.Cluster} {
		for k, v := range group {
			if schema.Secret(EnvKey(k)) && schema.Secret(k) {
				return errors.New("秘密情報は env/secrets.env に設定してください")
			}
			if err := schema.Check(k, v); err != nil {
				return err
			}
		}
	}
	for k := range m.Features {
		if _, ok := schema.Fields[EnvKey(k)]; !ok {
			return fmt.Errorf("未対応の features.%s は overrides に指定してください", k)
		}
	}
	return nil
}

// EnvKey はマニフェストの短縮名を実際の変数名へ戻す。
func EnvKey(k string) string { return "SINCRO_" + strings.ToUpper(k) }

// Encode は保存前にも秘密値や不正な項目を検査する。
func (m Manifest) Encode() ([]byte, error) {
	if err := m.Check(); err != nil {
		return nil, err
	}
	return yaml.Marshal(m)
}
