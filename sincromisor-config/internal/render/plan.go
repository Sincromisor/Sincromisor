package render

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"maps"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/schema"
	"strconv"
	"strings"
)

// SharedSecrets は親で発行し、再生成しても変えない認証情報。
var SharedSecrets = []string{"SINCRO_AGENT_ADMIN_TOKEN", "SINCRO_S3_ACCESS_KEY", "SINCRO_S3_SECRET_KEY"}

// Plan はファイルを変更せず、既存の秘密値と明示された更新だけを反映する。
func (s Snapshot) Plan(m model.Manifest, updates schema.Values) (Snapshot, error) {
	if err := m.Check(); err != nil {
		return Snapshot{}, err
	}
	v := preset(m)
	for k, x := range m.Features {
		v[model.EnvKey(k)] = x
	}
	maps.Copy(v, m.Overrides)
	for k, x := range m.Node.Access {
		if k != "management" {
			v[model.EnvKey(k)] = x
		}
	}
	for k, x := range m.Cluster {
		if k != "s3_host" {
			v[model.EnvKey(k)] = x
		}
	}
	if m.Mode != "standalone" {
		if _, ok := m.Overrides["COMPOSE_FILE"]; ok {
			return Snapshot{}, errors.New("分散構成の COMPOSE_FILE は自動設定されます")
		}
		if _, ok := m.Overrides["COMPOSE_PROFILES"]; ok {
			return Snapshot{}, errors.New("分散構成の担当機能は node.capabilities に指定してください")
		}
		distribute(m, v)
		if host := m.Cluster["s3_host"]; host != "" && (host == m.Node.IP) != v.Has("s3") {
			return Snapshot{}, errors.New("cluster.s3_host と担当機能が一致しません")
		}
	}
	if m.Node.Access["management"] == "true" {
		v["COMPOSE_FILE"] += ":compose/management.yml"
	}

	secrets := s.Secrets()
	maps.Copy(secrets, updates)
	for k := range secrets {
		if _, ok := v[k]; ok {
			return Snapshot{}, errors.New("秘密ファイルとマニフェストの項目が重複しています")
		}
	}
	maps.Copy(v, secrets)
	if m.Mode == "primary" {
		for _, k := range SharedSecrets {
			if v[k] == "" {
				var buf [24]byte
				rand.Read(buf[:])
				v[k] = hex.EncodeToString(buf[:])
			}
		}
	}
	return s.Split(v)
}

func preset(m model.Manifest) schema.Values {
	v := schema.Values{"COMPOSE_FILE": "compose.yml", "COMPOSE_PROFILES": "full,chat"}
	if m.Preset == "standard" {
		if len(m.Node.Capabilities) > 0 {
			v["COMPOSE_PROFILES"] = strings.Join(m.Node.Capabilities, ",")
		}
		return v
	}
	v["COMPOSE_PROFILES"] = m.Preset
	v["COMPOSE_FILE"] += ":compose/" + m.Preset + ".yml"
	v["SINCRO_RECOGNIZER_LAYOUT"] = "cpu-sincro"
	if m.Preset == "chat-lite" {
		v["SINCRO_RECOGNIZER_LAYOUT"] = "cpu-all"
		v["SINCRO_LLM_ENGINE"] = "external"
	}
	for k, x := range map[string]string{"CPU_RECOGNIZER_THREADS": "1", "CPU_RECOGNIZER_BEAM_SIZE": "1", "PROCESSOR_SEGMENTATION": "punctuation", "RTC_MAX_SESSIONS": "1", "TRANSLATE_MODE": "off", "SYNTHESIZER_ENGINE": "chibi", "RECOGNIZER_STORAGE": "off", "SYNTHESIZER_CACHE_POLICY": "off", "LOG_CONVERSATION_ENABLED": "false", "LOG_SYNTHESIS_ENABLED": "false"} {
		v["SINCRO_"+k] = x
	}
	return v
}

// NeedsS3 は担当する機能のうち、一つでも S3 へ書き込むものがあれば真を返す。
func NeedsS3(v schema.Values) bool {
	storage := v.Get("SINCRO_RECOGNIZER_STORAGE")
	return v.Has("recognizer") && storage != "off" && storage != "local" || v.Has("synthesizer") && v.Get("SINCRO_SYNTHESIZER_CACHE_POLICY") != "off"
}

// Endpoints は Compose が管理 IP へ公開するポートを登録変数の接頭辞に対応付ける。
func Endpoints(v schema.Values) map[string]int {
	ports := map[string]int{}
	if v.Has("extractor") {
		ports["EXTRACTOR"] = 8002
	}
	if v.Has("recognizer") {
		if v.Get("SINCRO_RECOGNIZER_LAYOUT") == "current" {
			ports["RECOGNIZER"] = 8003
		} else {
			ports["CPU_RECOGNIZER"] = 8006
		}
	}
	if v.Has("processor") {
		ports["PROCESSOR"] = 8004
	}
	if v.Has("synthesizer") {
		ports["SYNTHESIZER"] = 8005
	}
	if v.Has("analyzer") || v.Has("synthesizer") && v.Get("SINCRO_SYNTHESIZER_ENGINE") == "voicevox" {
		ports["ANALYZER"] = 8008
	}
	if v.Has("translate") {
		ports["TRANSLATOR"] = 8009
	}
	return ports
}

func distribute(m model.Manifest, v schema.Values) {
	ip := m.Node.IP
	v["COMPOSE_PROFILES"] = strings.Join(m.Node.Capabilities, ",")
	v["COMPOSE_FILE"] += ":compose/distributed.yml"
	v["SINCRO_CONSUL_PUBLISH_HOST"] = ip
	v["SINCRO_CONSUL_ADVERTISE_ADDR"] = ip
	v["SINCRO_LOG_HOST"] = m.Node.Name
	if m.Mode == "primary" {
		v["COMPOSE_PROFILES"] = strings.TrimSuffix("primary,"+v["COMPOSE_PROFILES"], ",")
		// bandog は同居するサーバーの非公開 DNS を使う。
		delete(v, "SINCRO_CONSUL_SERVER_HOST")
	} else {
		v["COMPOSE_FILE"] += ":compose/distributed-member.yml"
	}
	if v.Has("s3") {
		v["SINCRO_S3_PUBLIC_BIND_HOST"] = ip
	} else if NeedsS3(v) {
		v["COMPOSE_FILE"] += ":compose/distributed-remote-s3.yml"
	}
	if v.Has("rtc") {
		v["SINCRO_PION_SERVICE_BIND_HOST"] = ip
	}
	for service, port := range Endpoints(v) {
		prefix := "SINCRO_" + service + "_PUBLIC_BIND_"
		v[prefix+"HOST"] = ip
		v[prefix+"PORT"] = strconv.Itoa(port)
	}
}
