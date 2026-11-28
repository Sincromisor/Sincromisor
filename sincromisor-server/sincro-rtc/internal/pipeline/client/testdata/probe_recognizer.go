// 本番認識クライアントへ合成PCMを送り、各要求の識別情報と一応答を照合する手動結合試験。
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
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/discovery"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// targetResolver は配置切替を迂回し、明示された一つの試験サービスだけへ接続する。
type targetResolver struct{ endpoint discovery.Endpoint }

func (r targetResolver) Resolve(context.Context, discovery.Service) (discovery.Endpoint, error) {
	return r.endpoint, nil
}

func main() {
	address := flag.String("address", "", "試験認識器のhost:port")
	pcm := flag.String("pcm", "", "16kHz mono s16leの合成音声ファイル")
	session := flag.String("session", "cpu-probe", "保存記録と照合するセッションID")
	flag.Parse()
	if err := run(*address, *pcm, *session); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// run は実クライアントとその接続の終了を所有する。本文の出力は非公開試験原本へ保存する。
func run(address, path, session string) error {
	host, portText, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	port, err := strconv.ParseUint(portText, 10, 16)
	if err != nil {
		return err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if len(data) == 0 || len(data)%2 != 0 {
		return errors.New("PCM must contain whole samples")
	}
	resolver := targetResolver{discovery.Endpoint{Host: host, Port: uint16(port), Source: discovery.EndpointSourceFallback}}
	recognizer, err := client.NewRecognizer(client.DefaultConfig(session, "chat"), resolver, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	defer recognizer.Close()
	if err := recognizer.Connect(ctx); err != nil {
		return err
	}
	return replay(ctx, recognizer, data, session)
}

// replay は500msずつ供給し、推論中の差分を次要求へ結合する。通番は飛んでも厳密増加する。
func replay(ctx context.Context, recognizer *client.Recognizer, pcm []byte, session string) error {
	started := time.Now()
	sent := 0
	for sent < len(pcm) {
		available := min(len(pcm), max(sent+16000, int(time.Since(started).Seconds()*2)*16000))
		available -= available % 2
		due := started.Add(time.Duration(available) * time.Second / 32000)
		if delay := time.Until(due); delay > 0 {
			time.Sleep(delay)
		}
		request := protocol.ExtractorResult{SessionID: session, SpeechID: 1, SequenceID: int64(available / 2), StartAt: float64(started.UnixMilli()) / 1000,
			Confirmed: available == len(pcm), Voice: pcm[sent:available], VoiceDType: "int16", VoiceSamplingRate: 16000, VoiceSampleBytes: 2, VoiceChannels: 1}
		if err := recognizer.SendExtraction(ctx, request); err != nil {
			return err
		}
		select {
		case result, ok := <-recognizer.Results():
			if !ok {
				return errors.New("recognizer closed without response")
			}
			if result.SessionID != session || result.SpeechID != 1 || result.SequenceID != request.SequenceID || result.Confirmed != request.Confirmed {
				return errors.New("recognizer response identity mismatch")
			}
			if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
				return err
			}
		case <-ctx.Done():
			return ctx.Err()
		}
		sent = available
	}
	return nil
}
