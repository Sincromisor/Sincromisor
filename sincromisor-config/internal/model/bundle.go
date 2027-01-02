package model

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"sincromisor/config/internal/schema"
	"slices"
	"strings"
)

// Bundle は親が選んだ共通設定と共有鍵だけを運ぶ。Base64 は暗号化ではない。
type Bundle struct {
	Version int           `json:"version"`
	Cluster schema.Values `json:"cluster"`
	Secrets schema.Values `json:"secrets,omitempty"`
}

// Keys は外部 API の認証情報とノード固有値を参加先へ配らないための許可リスト。
var Keys = []string{"SINCRO_AGENT_ADMIN_TOKEN", "SINCRO_S3_ACCESS_KEY", "SINCRO_S3_SECRET_KEY"}

// Check はローカルのファイル名や任意の環境変数を参加情報から指定させない。
func (b Bundle) Check() error {
	if b.Version != 1 {
		return errors.New("未対応の参加情報です")
	}
	for k, v := range b.Cluster {
		if !slices.Contains(Shared, k) {
			return errors.New("不明な共通設定です")
		}
		if k == "s3_host" || k == "consul_server_host" {
			ip, err := netip.ParseAddr(v)
			if err != nil || !ip.Is4() || !ip.IsGlobalUnicast() {
				return errors.New("親と S3 の管理 IPv4 を確認してください")
			}
		}
		if err := schema.Check(EnvKey(k), v); err != nil {
			return err
		}
	}
	for _, key := range Shared {
		if _, ok := b.Cluster[key]; !ok && key != "s3_host" && key != "auth_agent_server_url" {
			return errors.New("共通設定が不足しています")
		}
	}
	if b.Secrets != nil {
		if len(b.Secrets) != len(Keys) {
			return errors.New("共有鍵が不完全です")
		}
		for _, k := range Keys {
			if b.Secrets[k] == "" || strings.ContainsAny(b.Secrets[k], "\r\n\x00") {
				return errors.New("共有鍵が不正です")
			}
		}
	}
	return nil
}

// Token はコピー用に単一行で直列化する。
func (b Bundle) Token() (string, error) {
	if err := b.Check(); err != nil {
		return "", err
	}
	data, err := json.Marshal(b)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(data), nil
}

// Decode は破損したデータや余計なフィールドを入力内容を出さずに拒否する。
func Decode(token string) (Bundle, error) {
	var b Bundle
	data, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(token))
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err != nil || dec.Decode(&b) != nil || dec.Decode(new(any)) != io.EOF {
		return b, errors.New("参加情報の形式が不正です")
	}
	return b, b.Check()
}
