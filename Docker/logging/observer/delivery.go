// 配送の累計と原本消失を観測し、読取位置やログ本文そのものは所有しない。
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

// deliveryStateは監視再作成をまたぐ観測時刻、累計と送信先別の再試行状態を保存し、ログ本文を持たない。
type deliveryState struct {
	LastObserved, LastSuccess, VectorStarted string
	Sent, Discarded, Errors                  float64
	ProbeSent, ProbeDiscarded, ProbeErrors   float64
	Retrying, ProbeRetrying                  bool
}

// deliveryMetricsは固定版Vectorの通常・死活確認用の送信先だけを読む。任意labelや指標名は出力しない。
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
	if _, ok := values["buffer_limit_bytes"]; !ok {
		if _, ok := values["buffer_limit_events"]; !ok {
			return nil, fmt.Errorf("metrics_missing")
		}
	}
	return values, nil
}

// deliveryは中央受理・滞留・破棄と観測不在を記録し、不明な欠落を0と推測しない。
func (o *observer) delivery(ctx context.Context) error {
	now := observerNow().UTC().Format(time.RFC3339Nano)
	startID := o.vectorStarted
	if startID == "" {
		return fmt.Errorf("collector_unavailable")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://vector:9598/metrics", nil)
	if err != nil {
		return fmt.Errorf("metrics_request_invalid")
	}
	response, err := o.vector.Do(req)
	if err != nil {
		return fmt.Errorf("collector_metrics_unavailable")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("collector_metrics_unavailable")
	}
	values, err := deliveryMetrics(response.Body)
	if err != nil {
		return err
	}
	// metrics取得中のVector再作成を検出する。先に読んだ旧start_idへ新プロセスの累計を保存しない。
	if err := o.collectorHealth(observerNow().UTC()); err != nil || o.vectorStarted != startID {
		return fmt.Errorf("collector_restarted_during_metrics")
	}
	prior := o.deliveryState
	// 保存済みStartedAtはRFC3339、現在の起動識別子はUUIDである。旧形式も安全側で再起動扱いにする。
	if prior.VectorStarted != "" && prior.VectorStarted != o.vectorStarted {
		o.changed("delivery:restart", map[string]any{"event": "logging_recovery", "reason": "collector_restarted", "from": prior.LastObserved, "to": now, "loss_count": nil, "replay_possible": true})
		prior.Sent = 0
		prior.Discarded = 0
		prior.Errors = 0
		prior.ProbeSent, prior.ProbeDiscarded, prior.ProbeErrors = 0, 0, 0
		prior.Retrying, prior.ProbeRetrying = false, false
		o.reportSince = time.Time{}
	}
	if values["sent_events"] > prior.Sent || values["probe_sent_events"] > prior.ProbeSent {
		o.deliveryState.LastSuccess = now
	}
	if prior.LastObserved == "" {
		// Dockerのnon-blockingメモリバッファには破棄数の公開指標がない。原本以前は常に未計測と明示する。
		o.changed("delivery:unmeasured", map[string]any{"event": "logging_loss_unknown", "reason": "docker_buffer_unmeasured", "from": now, "loss_count": nil})
	}
	// 二つの送信先を別々に比較し、一方の送信成功で他方の滞留を隠さない。
	discarded := max(0, values["discarded_events"]-prior.Discarded) + max(0, values["probe_discarded_events"]-prior.ProbeDiscarded)
	if discarded > 0 {
		o.emit(map[string]any{"event": "logging_discarded", "level": "error", "count": discarded, "from": prior.LastObserved, "to": now})
	}
	// 送信先ごとに、エラー増加から次の受理・破棄までを追う。復旧済みの累計は新しい滞留の根拠にしない。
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
	err = o.gapError()
	if err == nil {
		switch {
		case discarded > 0:
			err = errors.New("delivery_discarded")
			// 死活確認はHTTP要求の送信中にメモリバッファが空になる。通常ログだけ滞留も条件にする。
		case retrying && values["buffer_events"] > 0, probeRetrying:
			err = errors.New("delivery_retrying")
		}
	}
	o.reportDelivery(observerNow().UTC(), values, err)
	return err
}

// reportDeliveryは観測を5秒ごとに続け、初回・状態変化と5分間の差分だけを出力する。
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

// gapErrorは保持できなかった原本の区間を独立して記録し、解除されるまで異常を返す。
func (o *observer) gapError() error {
	// cursor消失は再読取開始前またはhealthcheckで残す。確認後の手動解除まで異常を維持する。
	gap, err := os.ReadFile(journalGapPath)
	if err == nil {
		var interval struct{ From, To string }
		if len(gap) > 1024 || json.Unmarshal(gap, &interval) != nil {
			return fmt.Errorf("journal_gap_state_invalid")
		}
		if _, err := time.Parse(time.RFC3339Nano, interval.From); err != nil {
			interval.From = "unknown"
		}
		if _, err := time.Parse(time.RFC3339Nano, interval.To); err != nil {
			interval.To = "unknown"
		}
		o.changed("delivery:gap", map[string]any{"event": "logging_loss_unknown", "reason": "journal_cursor_missing", "from": interval.From, "to": interval.To, "loss_count": nil})
		return fmt.Errorf("journal_cursor_missing")
	}
	if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("journal_gap_state_unreadable")
	}
	return nil
}

// saveDeliveryは最終観測を同じボリューム内で原子的に更新する。書込不能も監視異常とする。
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
