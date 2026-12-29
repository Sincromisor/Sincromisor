// 配置から選んだ実認識器と既存の応答・合成経路を確認する手動結合試験。
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/discovery"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// observedResolver は本番探索が選んだ接続先だけを試験記録へ残す。
type observedResolver struct {
	discovery.Resolver
	endpoints map[discovery.Service]discovery.Endpoint
}

// Resolve は選択結果を保存し、本番の失敗を変更せず呼出し元へ返す。
func (r *observedResolver) Resolve(ctx context.Context, service discovery.Service) (discovery.Endpoint, error) {
	e, err := r.Resolver.Resolve(ctx, service)
	r.endpoints[service] = e
	return e, err
}

// probeOptions は外部から指定する試験条件だけを保持する。
type probeOptions struct {
	layout, mode, consul, pcm, session, fallbackAddress string
	recognitionOnly                                     bool
}

func main() {
	var options probeOptions
	flag.StringVar(&options.layout, "layout", "current", "認識器配置")
	flag.StringVar(&options.mode, "mode", "chat", "会話モード")
	flag.StringVar(&options.consul, "consul", "", "試験用ConsulのHTTP origin")
	flag.StringVar(&options.pcm, "pcm", "", "16kHz mono s16leの合成音声")
	flag.StringVar(&options.session, "session", "layout-probe", "試験記録の識別子")
	flag.BoolVar(&options.recognitionOnly, "recognition-only", false, "接続と認識だけを確認する")
	flag.StringVar(&options.fallbackAddress, "fallback-address", "", "縮退先の試験host:port")
	flag.Parse()
	if err := run(options); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// run は4接続の寿命を所有し、既知の発話区間を認識へ渡して確定後の応答と合成を回収する。
// 本文・探索先を含む出力は非公開の試験原本として保存する。
func run(options probeOptions) error {
	layout, err := config.ParseRecognizerLayout(options.layout)
	if err != nil {
		return err
	}
	resolver, err := makeResolver(options)
	if err != nil {
		return err
	}
	observed := &observedResolver{Resolver: resolver, endpoints: make(map[discovery.Service]discovery.Endpoint)}
	factory, err := client.NewSetFactory(client.SetFactoryOptions{
		Layout:   layout,
		Resolver: observed,
		Logger:   slog.New(slog.NewTextHandler(io.Discard, nil)),
		Now:      time.Now,
	})
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	set, err := factory.Connect(ctx, options.session, options.mode, 0, 0)
	if err != nil {
		// 失敗した探索の安全な分類も残し、別サービスへの暗黙接続を検査できるようにする。
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"endpoints": observed.endpoints, "connected": false})
		return err
	}
	defer set.Close()
	data, err := os.ReadFile(options.pcm)
	if err != nil {
		return err
	}
	if len(data) == 0 || len(data)%2 != 0 {
		return errors.New("invalid PCM")
	}
	started := time.Now()
	request := protocol.ExtractorResult{SessionID: options.session, SpeechID: 1, SequenceID: 1, StartAt: float64(started.UnixMilli()) / 1000, Confirmed: true, Voice: data, VoiceDType: "int16", VoiceSamplingRate: 16000, VoiceSampleBytes: 2, VoiceChannels: 1}
	if err := set.Recognizer().SendExtraction(ctx, request); err != nil {
		return err
	}
	var recognized protocol.RecognizerResult
	select {
	case value, ok := <-set.Recognizer().Results():
		if !ok {
			return errors.New("recognizer closed")
		}
		recognized = value
	case <-ctx.Done():
		return ctx.Err()
	}
	if !recognized.Confirmed {
		return errors.New("recognition not confirmed")
	}
	record := map[string]any{"layout": options.layout, "mode": options.mode, "endpoints": observed.endpoints, "recognition": recognized}
	if options.recognitionOnly {
		return json.NewEncoder(os.Stdout).Encode(record)
	}
	response, err := respond(ctx, set, recognized)
	if err != nil {
		return err
	}
	for key, value := range response {
		record[key] = value
	}
	return json.NewEncoder(os.Stdout).Encode(record)
}

// respond は確定文だけを既存の応答・合成経路へ送り、全合成要求の完了まで待つ。
func respond(ctx context.Context, set client.Set, recognized protocol.RecognizerResult) (map[string]any, error) {
	session := recognized.SessionID
	var text strings.Builder
	for _, token := range recognized.Result {
		text.WriteString(token.Text)
	}
	msg := protocol.ChatMessage{SpeechID: 1, MessageID: session + "-user", MessageType: "user", SpeakerID: "user", SpeakerName: "利用者", Message: text.String(), CreatedAt: float64(time.Now().UnixMilli()) / 1000}
	if err := set.Processor().SendRequest(ctx, protocol.ProcessorRequest{AttemptID: 1, SessionID: session, SequenceID: 1, Confirmed: true, SpeakerRole: "member", History: protocol.ChatHistory{Messages: []protocol.ChatMessage{}}, RequestMessage: msg}); err != nil {
		return nil, err
	}
	responses := []protocol.ChatMessage{}
	audioBytes := 0
	ended := false
	sentAudio, completedAudio := 0, 0
	for !ended || completedAudio < sentAudio {
		select {
		case value, ok := <-set.Processor().Results():
			if !ok {
				return nil, errors.New("processor closed")
			}
			responses = append(responses, value.ResponseMessage)
			ended = value.EndOfResponse
			if value.VoiceText != nil && *value.VoiceText != "" {
				if err := set.Synthesizer().SendResult(ctx, value); err != nil {
					return nil, err
				}
				sentAudio++
			}
		case value, ok := <-set.Synthesizer().Results():
			if !ok {
				return nil, errors.New("synthesizer closed")
			}
			audioBytes += len(value.PCM)
			if value.Final {
				completedAudio++
			}
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if audioBytes == 0 {
		return nil, errors.New("empty synthesized audio")
	}
	record := map[string]any{}
	record["responses"] = responses
	record["audio_bytes"] = audioBytes
	record["end_of_response"] = ended
	record["end_of_audio"] = completedAudio == sentAudio
	return record, nil
}

// makeResolver は縮退先を明示した欠損試験にも本番の探索規則を適用する。
func makeResolver(options probeOptions) (discovery.Resolver, error) {
	cfg := discovery.ResolverConfig{ConsulBaseURL: options.consul, RequestTimeout: time.Second}
	if options.fallbackAddress != "" {
		host, port, err := net.SplitHostPort(options.fallbackAddress)
		if err != nil {
			return nil, err
		}
		value, err := strconv.ParseUint(port, 10, 16)
		if err != nil {
			return nil, err
		}
		cfg.FallbackHost = host
		cfg.FallbackPort = uint16(value)
	}
	return discovery.NewResolver(cfg, nil, nil)
}
