package main

import (
	"context"
	"io"
	"log/slog"
	"strings"
)

// newJSONLogger は起動前後で同じJSONL書式を使い、診断属性を共通項目へ対応付ける。
func newJSONLogger(output io.Writer) *slog.Logger {
	handler := slog.NewJSONHandler(output, &slog.HandlerOptions{
		Level: slog.LevelInfo,
		ReplaceAttr: func(groups []string, attr slog.Attr) slog.Attr {
			if len(groups) == 0 {
				switch attr.Key {
				case slog.TimeKey:
					attr.Key = "timestamp"
					attr.Value = slog.TimeValue(attr.Value.Time().UTC())
				case slog.MessageKey:
					attr.Key = "message"
				case slog.LevelKey:
					attr.Value = slog.StringValue(strings.ToLower(attr.Value.String()))
				}
			}
			return attr
		},
	})
	return slog.New(eventHandler{Handler: handler, fallback: slog.String("event", "log")})
}

// eventHandlerは明示したトップレベルのイベント名を優先し、未指定の行に既定名を補う。
type eventHandler struct {
	slog.Handler
	fallback slog.Attr
}

func (h eventHandler) Handle(ctx context.Context, record slog.Record) error {
	explicit := false
	record.Attrs(func(a slog.Attr) bool {
		explicit = a.Key == "event"
		return !explicit
	})
	if !explicit {
		record.AddAttrs(h.fallback)
	}
	return h.Handler.Handle(ctx, record)
}

// WithAttrsで指定したイベント名も、各行が上書きできる既定名として保持する。
func (h eventHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	rest := make([]slog.Attr, 0, len(attrs))
	for _, a := range attrs {
		if a.Key == "event" {
			h.fallback = a
		} else {
			rest = append(rest, a)
		}
	}
	h.Handler = h.Handler.WithAttrs(rest)
	return h
}

// グループ内のeventは別の項目なので、グループを開く前にトップレベルの名前を確定する。
func (h eventHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	return h.Handler.WithAttrs([]slog.Attr{h.fallback}).WithGroup(name)
}
