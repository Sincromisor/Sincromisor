package protocol

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestFixtures(t *testing.T) {
	manifest, err := os.ReadFile("testdata/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var entries map[string]struct {
		ByteLength int    `json:"byte_length"`
		SHA256     string `json:"sha256"`
	}
	if err = json.Unmarshal(manifest, &entries); err != nil || len(entries) != 9 {
		t.Fatal("invalid manifest", err)
	}
	for name, entry := range entries {
		t.Run(name, func(t *testing.T) {
			data, err := os.ReadFile("testdata/" + name)
			if err != nil || len(data) != entry.ByteLength || fmt.Sprintf("%x", sha256.Sum256(data)) != entry.SHA256 {
				t.Fatal("invalid fixture", err)
			}
			switch {
			case strings.HasPrefix(name, "event_"):
				event, err := DecodeEvent(data)
				if err != nil {
					t.Fatal(err)
				}
				if name != "event_"+event.EventType+".msgpack" {
					t.Fatal("wrong event")
				}
				encoded, err := EncodeEvent(event)
				if err != nil {
					t.Fatal(err)
				}
				again, err := DecodeEvent(encoded)
				if err != nil || !reflect.DeepEqual(event, again) {
					t.Fatal("event round trip", err)
				}
			case strings.HasPrefix(name, "initialize_"):
				request, err := DecodeInitialize(data)
				if err != nil {
					t.Fatal(err)
				}
				encoded, err := EncodeInitialize(request)
				if err != nil {
					t.Fatal(err)
				}
				again, err := DecodeInitialize(encoded)
				if err != nil || !reflect.DeepEqual(request, again) {
					t.Fatal("initialize round trip", err)
				}
			default:
				request, err := DecodeControl(data)
				if err != nil {
					t.Fatal(err)
				}
				encoded, err := EncodeControl(request)
				if err != nil || string(encoded) != string(data) {
					t.Fatal("control round trip", err)
				}
			}
		})
	}
}
