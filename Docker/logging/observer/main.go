// Package main は Vector の収集状態と配送指標を監視し、中央ログ用の有限な JSONL と
// 内部死活確認 HTTP エンドポイント（/collector, /health）を提供する log-observer を実装する。
//
// 役割分担:
// - Vector healthcheck が共有ボリュームへ書き込む collector-health.json の鮮度・固定理由を検証する。
// - delivery.go が Vector の Prometheus metrics（:9598/metrics）から送信・滞留・破棄の差分を判定する。
// - Docker ソケットや Consul API には接続せず、過去の欠落記録を残したまま現在の正常性だけで死活判定する。
package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"sync/atomic"
	"syscall"
	"time"
)

// collectorStateTTL は Vector healthcheck の 10 秒周期・最大 10 秒タイムアウトと
// observer の 5 秒監視周期を踏まえ、2 回分の遅延を許容しつつ古い成功状態を失効させる上限である。
const collectorStateTTL = 45 * time.Second

var (
	collectorStatePath       = "/var/lib/vector/collector-health.json"
	deliveryStatePath        = "/var/lib/log-observer/delivery.json"
	observerNow              = time.Now
	errCollectorStateMissing = errors.New("collector_state_missing")
	errCollectorStateInvalid = errors.New("collector_state_invalid")
	errCollectorStateStale   = errors.New("collector_state_stale")
	errCollectorUnavailable  = errors.New("collector_unavailable")
	startIDPattern           = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

// collectorState は Vector healthcheck が原子的に更新する収集状態である。
// start_id が変わると前回の配送累計を比較できないため、delivery.go は不明区間として再初期化する。
type collectorState struct {
	StartID   string `json:"start_id"`
	CheckedAt string `json:"checked_at"`
	Healthy   bool   `json:"healthy"`
	Reason    string `json:"reason"`
}

// observer は共有状態ファイルと Vector の配送指標だけを監視し、同一周期の判定結果を
// /health と /collector の公開状態へ反映する。
type observer struct {
	vector           *http.Client
	emit             func(map[string]any)
	previous         map[string]string
	ready            atomic.Bool
	collectorReady   atomic.Bool
	vectorStarted    string
	unavailableSince string
	restartedThisRun bool
	deliveryState    deliveryState
	reportSince      time.Time
	reportSent       float64
	reportStatus     string
}

// changed は同一キーで直前と同じ内容の連続出力を抑止する。
func (o *observer) changed(key string, value map[string]any) {
	encoded, err := json.Marshal(value)
	if err != nil || o.previous[key] == string(encoded) {
		return
	}
	o.previous[key] = string(encoded)
	o.emit(value)
}

// collectorHealth は状態ファイルの欠落・破損・期限切れ・未来時刻・異常をすべて失敗として返す。
// ここでは HTTP 公開状態を変更せず、run が配送判定まで完了した同一周期で反映する。
// Vector 停止・再作成後に前回の成功結果を使わないため、mtime ではなく checked_at を検証する。
func (o *observer) collectorHealth(now time.Time) error {
	o.vectorStarted = ""
	data, err := os.ReadFile(collectorStatePath)
	if err != nil || len(data) > 1024 {
		return errCollectorStateMissing
	}
	var state collectorState
	if json.Unmarshal(data, &state) != nil || !startIDPattern.MatchString(state.StartID) || !validCollectorReason(state.Reason) {
		return errCollectorStateInvalid
	}
	checked, err := time.Parse(time.RFC3339, state.CheckedAt)
	if err != nil || checked.After(now) || now.Sub(checked) > collectorStateTTL {
		return errCollectorStateStale
	}
	if !state.Healthy {
		return errCollectorUnavailable
	}
	o.vectorStarted = state.StartID
	return nil
}

// validCollectorReason は healthcheck が書き込む固定語彙だけを受理し、共有ボリューム経由の任意本文を防ぐ。
func validCollectorReason(reason string) bool {
	switch reason {
	case "starting", "state_invalid", "vector_unavailable", "fluent_input_unavailable", "available":
		return true
	}
	return false
}

// run は 5 秒ごとに収集状態と配送指標を判定し、両方正常な周期だけ /collector と /health を 200 にする。
// 収集不能になった区間は開始時に logging_loss_unknown（loss_count=null）を記録し、
// 再起動を伴わない復旧でも終了時刻付きの logging_recovery を残して自動復帰する。
func (o *observer) run(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		now := observerNow().UTC()
		o.restartedThisRun = false
		collectorErr := o.collectorHealth(now)
		o.failure("collector_state", collectorErr)
		deliveryErr := o.delivery(ctx)
		o.failure("logging_delivery", deliveryErr)
		o.recordUnavailableInterval(now, deliveryErr)
		ready := collectorErr == nil && deliveryErr == nil
		o.collectorReady.Store(ready)
		o.ready.Store(ready)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// recordUnavailableInterval は収集不在の開始と復旧の区間を記録し、件数不明を loss_count=nil で明示する。
func (o *observer) recordUnavailableInterval(now time.Time, deliveryErr error) {
	if deliveryErr == nil {
		if o.unavailableSince != "" {
			if !o.restartedThisRun {
				o.emit(map[string]any{
					"event":           "logging_recovery",
					"reason":          "collector_available",
					"from":            o.unavailableSince,
					"to":              now.Format(time.RFC3339Nano),
					"loss_count":      nil,
					"replay_possible": true,
				})
			}
			o.unavailableSince = ""
		}
		return
	}
	reason := deliveryErr.Error()
	if (reason != "collector_metrics_unavailable" && reason != "collector_unavailable") || o.unavailableSince != "" || o.deliveryState.LastObserved == "" {
		return
	}
	o.unavailableSince = o.deliveryState.LastObserved
	o.emit(map[string]any{
		"event":      "logging_loss_unknown",
		"level":      "warn",
		"reason":     "collector_unavailable",
		"from":       o.unavailableSince,
		"to":         now.Format(time.RFC3339Nano),
		"loss_count": nil,
	})
}

// failure は収集・配送の異常と復旧を同じキーで記録し、相手先 URL や本文を含めない。
func (o *observer) failure(source string, err error) {
	status, reason, level := "passing", "available", "info"
	if err != nil {
		status, reason, level = "critical", err.Error(), "error"
	}
	o.changed("query:"+source, map[string]any{"event": "observer_query", "level": level, "source": source, "status": status, "reason": reason})
}

// main は状態ファイル読み込み、内部 HTTP サーバー、終了シグナル処理の生存期間を所有する。
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	encoder := json.NewEncoder(os.Stdout)
	emit := func(row map[string]any) {
		if _, ok := row["timestamp"]; !ok {
			row["timestamp"] = time.Now().UTC().Format(time.RFC3339Nano)
		}
		if _, ok := row["level"]; !ok {
			row["level"] = "info"
		}
		row["message"] = row["event"]
		if encoder.Encode(row) != nil {
			stop()
		}
	}
	o := observer{vector: &http.Client{Timeout: 5 * time.Second}, emit: emit, previous: map[string]string{}}
	// 旧形式の状態ファイルも含め、起動識別子が一致しなければ delivery.go が不明区間として再初期化する。
	if data, err := os.ReadFile(deliveryStatePath); err == nil && len(data) <= 4096 {
		if json.Unmarshal(data, &o.deliveryState) != nil {
			emit(map[string]any{"event": "observer_startup_failed", "level": "error", "reason": "delivery_state_invalid"})
		}
	}
	server := &http.Server{Addr: ":8687", ReadHeaderTimeout: 3 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ready := o.ready.Load()
		if r.URL.Path == "/collector" {
			ready = o.collectorReady.Load()
		}
		if !ready {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		_, _ = io.WriteString(w, "observer\n")
	})}
	// HTTP サーバー goroutine は main が終了時に server.Close() で停止させ、完了まで待機する。
	serverDone := make(chan struct{})
	go func() {
		defer close(serverDone)
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			stop()
		}
	}()
	o.run(ctx)
	if server.Close() != nil {
		emit(map[string]any{"event": "observer_shutdown_failed", "level": "error"})
	}
	<-serverDone
}
