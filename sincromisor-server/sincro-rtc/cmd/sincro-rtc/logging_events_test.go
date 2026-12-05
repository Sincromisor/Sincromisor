package main

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
)

// 本番のJSONLで本文とイベント名を検索でき、既定名の重複がないことを確認する。
func TestJSONLogEvent(t *testing.T) {
	for _, event := range []string{"log", "pipeline_connect_result", "pipeline_connect_failed", "pipeline_interrupted", "service_discovery"} {
		var out bytes.Buffer
		logger := newJSONLogger(&out)
		if event == "log" {
			logger.Info("ordinary")
		} else {
			logger.With("session_id", "example").Warn(event, slog.String("event", event))
		}
		var row map[string]any
		if err := json.Unmarshal(out.Bytes(), &row); err != nil {
			t.Fatal(err)
		}
		if row["event"] != event || strings.Count(out.String(), `"event":`) != 1 || row["message"] == nil {
			t.Fatal(out.String())
		}
	}
}
