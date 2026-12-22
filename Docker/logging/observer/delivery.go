// delivery.go は Vector の配送メトリクスから通常・死活確認ログの受理、滞留、破棄、再起動を観測する。
// 過去の欠落マーカー（旧 journal-gap.json 等）に依存せず、現在の配送状態だけで正常性を判定する。
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// deliveryState は observer 再作成をまたいで前回観測時刻、送信先別の累計と再試行状態を永続化する。
type deliveryState struct {
	LastObserved, LastSuccess, VectorStarted string
	Sent, Discarded, Errors                  float64
	ProbeSent, ProbeDiscarded, ProbeErrors   float64
	Retrying, ProbeRetrying                  bool
}

// deliveryMetrics は Vector の通常送信先（central）と死活確認送信先（probe_central）の指標だけを集計する。
// 両送信先のバッファ上限指標が揃わなければ欠損（metrics_missing）とし、任意の Prometheus ラベル値は取り込まない。
func deliveryMetrics(reader io.Reader) (map[string]float64, error) {
	names := map[string]string{
		"vector_buffer_size_bytes": "buffer_bytes", "vector_buffer_max_size_events": "buffer_limit_events",
		"vector_buffer_max_size_bytes": "buffer_limit_bytes",
		"vector_buffer_size_events":    "buffer_events", "vector_component_sent_events_total": "sent_events",
		"vector_component_discarded_events_total": "discarded_events", "vector_buffer_discarded_events_total": "discarded_events",
		"vector_component_errors_total": "errors",
	}
	values := map[string]float64{}
	scanner := bufio.NewScanner(io.LimitReader(reader, 2<<20))
	for scanner.Scan() {
		line := scanner.Text()
		prefix := ""
		if strings.Contains(line, `component_id="probe_central"`) {
			prefix = "probe_"
		} else if !strings.Contains(line, `component_id="central"`) {
			continue
		}
		parts := strings.Fields(line)
		if len(parts) < 2 {
			continue
		}
		name, _, ok := strings.Cut(parts[0], "{")
		if !ok {
			continue
		}
		field, ok := names[name]
		if !ok {
			continue
		}
		value, err := strconv.ParseFloat(parts[1], 64)
		if err != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 {
			return nil, fmt.Errorf("metrics_invalid")
		}
		values[prefix+field] += value
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("metrics_invalid")
	}
	if !hasBufferLimit(values, "") || !hasBufferLimit(values, "probe_") {
		return nil, fmt.Errorf("metrics_missing")
	}
	return values, nil
}

func hasBufferLimit(values map[string]float64, prefix string) bool {
	if _, ok := values[prefix+"buffer_limit_bytes"]; ok {
		return true
	}
	_, ok := values[prefix+"buffer_limit_events"]
	return ok
}

// delivery は現在の配送正常性を判定し、再起動・破棄・滞留・未計測境界を構造化イベントとして記録する。
// Vector 内部で観測できた破棄件数は logging_discarded.count に記録し、Vector 受信前の Docker 非同期バッファや
// 受信先停止中に失われた未観測件数は推測せず loss_count=nil として扱う。
func (o *observer) delivery(ctx context.Context) error {
	now := observerNow().UTC().Format(time.RFC3339Nano)
	startID := o.vectorStarted
	if startID == "" {
		return fmt.Errorf("collector_unavailable")
	}
	values, err := o.fetchDeliveryMetrics(ctx, startID)
	if err != nil {
		return err
	}
	prior := o.resetOnCollectorRestart(now)
	if values["sent_events"] > prior.Sent || values["probe_sent_events"] > prior.ProbeSent {
		o.deliveryState.LastSuccess = now
	}
	if prior.LastObserved == "" {
		// Docker の non-blocking / fluentd-async バッファでの破棄数は公開されないため、未計測であることを初回に明示する。
		o.changed("delivery:unmeasured", map[string]any{"event": "logging_loss_unknown", "reason": "docker_buffer_unmeasured", "from": now, "loss_count": nil})
	}
	// 二つの送信先を別々に比較し、一方の送信成功で他方の滞留や破棄を隠さない。
	discarded := max(0, values["discarded_events"]-prior.Discarded) + max(0, values["probe_discarded_events"]-prior.ProbeDiscarded)
	if discarded > 0 {
		o.emit(map[string]any{"event": "logging_discarded", "level": "error", "count": discarded, "from": prior.LastObserved, "to": now})
	}
	// 送信先ごとに、エラー増加から次の受理または破棄が増えるまでを再試行中として追跡する。
	retrying := (prior.Retrying || values["errors"] > prior.Errors) &&
		values["sent_events"] <= prior.Sent && values["discarded_events"] <= prior.Discarded
	probeRetrying := (prior.ProbeRetrying || values["probe_errors"] > prior.ProbeErrors) &&
		values["probe_sent_events"] <= prior.ProbeSent && values["probe_discarded_events"] <= prior.ProbeDiscarded
	o.deliveryState = deliveryState{
		LastObserved: now, LastSuccess: o.deliveryState.LastSuccess, VectorStarted: o.vectorStarted,
		Sent: values["sent_events"], Discarded: values["discarded_events"], Errors: values["errors"], Retrying: retrying,
		ProbeSent: values["probe_sent_events"], ProbeDiscarded: values["probe_discarded_events"], ProbeErrors: values["probe_errors"], ProbeRetrying: probeRetrying,
	}
	if err := o.saveDelivery(); err != nil {
		return err
	}
	problem := classifyDeliveryProblem(discarded, retrying, probeRetrying, values)
	o.reportDelivery(observerNow().UTC(), values, problem)
	return problem
}

// fetchDeliveryMetrics は Vector metrics を取得し、取得中の Vector 再作成による累計混同を拒否する。
func (o *observer) fetchDeliveryMetrics(ctx context.Context, startID string) (map[string]float64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://vector:9598/metrics", nil)
	if err != nil {
		return nil, fmt.Errorf("metrics_request_invalid")
	}
	response, err := o.vector.Do(req)
	if err != nil {
		return nil, fmt.Errorf("collector_metrics_unavailable")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("collector_metrics_unavailable")
	}
	values, err := deliveryMetrics(response.Body)
	if err != nil {
		return nil, err
	}
	// 指標取得の途中で Vector が再起動した場合は、旧 start_id の状態へ新累計を保存しない。
	if err := o.collectorHealth(observerNow().UTC()); err != nil || o.vectorStarted != startID {
		return nil, fmt.Errorf("collector_restarted_during_metrics")
	}
	return values, nil
}

// resetOnCollectorRestart は起動 ID が変わった場合に累計を初期化し、再起動による不明区間を記録する。
func (o *observer) resetOnCollectorRestart(now string) deliveryState {
	prior := o.deliveryState
	if prior.VectorStarted != "" && prior.VectorStarted != o.vectorStarted {
		o.restartedThisRun = true
		o.changed("delivery:restart", map[string]any{
			"event":           "logging_recovery",
			"reason":          "collector_restarted",
			"from":            prior.LastObserved,
			"to":              now,
			"loss_count":      nil,
			"replay_possible": true,
		})
		prior.Sent, prior.Discarded, prior.Errors = 0, 0, 0
		prior.ProbeSent, prior.ProbeDiscarded, prior.ProbeErrors = 0, 0, 0
		prior.Retrying, prior.ProbeRetrying = false, false
		o.reportSince = time.Time{}
	}
	return prior
}

// classifyDeliveryProblem は破棄の増分と送信先別の再試行状態から現在の配送異常を判定する。
// 復旧後にバッファ残量が一時的に残るだけの状態では異常へ戻さない。
func classifyDeliveryProblem(discarded float64, retrying, probeRetrying bool, values map[string]float64) error {
	switch {
	case discarded > 0:
		return errors.New("delivery_discarded")
	case retrying && values["buffer_events"] > 0, probeRetrying:
		return errors.New("delivery_retrying")
	default:
		return nil
	}
}

// reportDelivery は観測を 5 秒ごとに続け、初回・状態変化と平常時 5 分間の要約だけを出力する。
func (o *observer) reportDelivery(now time.Time, values map[string]float64, problem error) {
	status := "available"
	if problem != nil {
		status = problem.Error()
	}
	first := o.reportSince.IsZero()
	changed := first || status != o.reportStatus
	if !changed && (problem != nil || now.Sub(o.reportSince) < 5*time.Minute) {
		return
	}
	sent := values["sent_events"] + values["probe_sent_events"]
	row := map[string]any{"event": "logging_delivery", "reason": status, "last_success_observed_at": o.deliveryState.LastSuccess, "loss_count": nil}
	for key, value := range values {
		row[key] = value
	}
	row["outcome"] = "state"
	if !first {
		row["sent_count"] = max(0, sent-o.reportSent)
		row["period_start"] = o.reportSince.Format(time.RFC3339Nano)
		row["period_end"] = now.Format(time.RFC3339Nano)
		if !changed {
			row["outcome"] = "summary"
		}
	}
	if problem != nil {
		row["level"] = "error"
	}
	o.emit(row)
	o.reportSince, o.reportSent, o.reportStatus = now, sent, status
}

// saveDelivery は最終観測状態を同一ボリューム内で原子的に保存する。書込失敗は監視異常とする。
func (o *observer) saveDelivery() error {
	path := deliveryStatePath
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return fmt.Errorf("delivery_state_unwritable")
	}
	data, err := json.Marshal(o.deliveryState)
	if err != nil {
		return fmt.Errorf("delivery_state_invalid")
	}
	if err = os.WriteFile(path+".tmp", data, 0600); err != nil {
		return fmt.Errorf("delivery_state_unwritable")
	}
	if err = os.Rename(path+".tmp", path); err != nil {
		return fmt.Errorf("delivery_state_unwritable")
	}
	return nil
}
