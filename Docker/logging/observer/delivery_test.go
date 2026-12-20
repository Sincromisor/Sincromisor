package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// sink以外の破棄・任意labelを混ぜず、欠落した指標や不正値を正常としない。
func TestDeliveryMetrics(t *testing.T) {
	raw := `vector_buffer_max_size_bytes{component_id="central"} 268435488
vector_buffer_max_size_bytes{component_id="probe_central"} 268435488
vector_buffer_size_bytes{component_id="central"} 1024
vector_component_sent_events_total{component_id="central"} 12
vector_component_discarded_events_total{component_id="central",intentional="true"} 3
vector_buffer_discarded_events_total{component_id="central"} 7
vector_component_discarded_events_total{component_id="probe_central"} 4
vector_component_discarded_events_total{component_id="unrelated"} 99
vector_component_errors_total{component_id="central",error_type="request_failed",private="secret"} 2
`
	values, err := deliveryMetrics(strings.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if values["sent_events"] != 12 || values["discarded_events"] != 10 || values["errors"] != 2 || values["probe_discarded_events"] != 4 || values["probe_buffer_limit_bytes"] != 268435488 || len(values) != 7 {
		t.Fatal(values)
	}
	for _, bad := range []string{"", strings.Replace(raw, `vector_buffer_max_size_bytes{component_id="probe_central"} 268435488`, "", 1), strings.Replace(raw, "1024", "NaN", 1), strings.Replace(raw, "1024", "-1", 1)} {
		if _, err := deliveryMetrics(strings.NewReader(bad)); err == nil {
			t.Fatal("invalid metrics accepted")
		}
	}
}

// 配送監視は起動IDが同じ累計だけを比較する。旧保存形式、旧journal-gap.jsonの残存、
// 破棄、再試行、回復をDockerなしで確認し、metrics取得後の状態再読を固定する。
func TestDeliveryStateTransitions(t *testing.T) {
	dir := t.TempDir()
	oldState, oldDelivery, oldNow := collectorStatePath, deliveryStatePath, observerNow
	collectorStatePath, deliveryStatePath = filepath.Join(dir, "collector.json"), filepath.Join(dir, "delivery.json")
	now := time.Date(2026, 10, 11, 12, 0, 0, 0, time.UTC)
	observerNow = func() time.Time { return now }
	t.Cleanup(func() {
		collectorStatePath, deliveryStatePath, observerNow = oldState, oldDelivery, oldNow
	})
	// 旧方式の journal-gap.json が既存ボリュームへ残っていても死活判定を異常にしない。
	if err := os.WriteFile(filepath.Join(dir, "journal-gap.json"), []byte(`{"event":"logging_loss_unknown","reason":"journal_cursor_missing","from":"2026-10-10T00:00:00Z","to":"2026-10-11T00:00:00Z","loss_count":null}`), 0600); err != nil {
		t.Fatal(err)
	}
	start := "01234567-89ab-cdef-0123-456789abcdef"
	writeState := func(id string) {
		if err := os.WriteFile(collectorStatePath, []byte(fmt.Sprintf(`{"start_id":"%s","checked_at":"%s","healthy":true,"reason":"available"}`, id, now.Format(time.RFC3339))), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeState(start)
	metrics := "vector_buffer_max_size_bytes{component_id=\"central\"} 10\nvector_buffer_max_size_bytes{component_id=\"probe_central\"} 10\nvector_buffer_size_events{component_id=\"central\"} 1\nvector_component_sent_events_total{component_id=\"central\"} 4\nvector_component_discarded_events_total{component_id=\"central\"} 0\nvector_component_errors_total{component_id=\"central\"} 0\n"
	changeDuringMetrics := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if changeDuringMetrics {
			writeState("fedcba98-7654-3210-fedc-ba9876543210")
			changeDuringMetrics = false
		}
		_, _ = w.Write([]byte(metrics))
	}))
	defer server.Close()
	target, _ := url.Parse(server.URL)
	transport := &http.Transport{Proxy: func(*http.Request) (*url.URL, error) { return target, nil }}
	defer transport.CloseIdleConnections()
	rows := []map[string]any{}
	o := observer{vector: &http.Client{Transport: transport}, previous: map[string]string{}, emit: func(row map[string]any) { rows = append(rows, row) }}
	if err := o.collectorHealth(now); err != nil {
		t.Fatal(err)
	}
	changeDuringMetrics = true
	if err := o.delivery(context.Background()); err == nil || err.Error() != "collector_restarted_during_metrics" {
		t.Fatal(err)
	}
	if err := o.collectorHealth(now); err != nil {
		t.Fatal(err)
	}
	if err := o.delivery(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(rows) == 0 || rows[0]["event"] != "logging_loss_unknown" {
		t.Fatal(rows)
	}
	// 旧StartedAtはUUIDと一致しないため、累計を引き継がず再起動・不明区間として扱う。
	o.deliveryState = deliveryState{LastObserved: now.Add(-time.Minute).Format(time.RFC3339Nano), VectorStarted: now.Add(-time.Minute).Format(time.RFC3339), Sent: 99, Discarded: 99}
	if err := o.delivery(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !containsEvent(rows, "logging_recovery") {
		t.Fatal(rows)
	}
	metrics = strings.Replace(metrics, " 0\nvector_component_errors", " 2\nvector_component_errors", 1)
	if err := o.delivery(context.Background()); err == nil || err.Error() != "delivery_discarded" {
		t.Fatal(err)
	}
	metrics = strings.Replace(metrics, "} 4", "} 3", 1)
	metrics = strings.Replace(metrics, "} 1\nvector_component_sent", "} 2\nvector_component_sent", 1)
	metrics = strings.Replace(metrics, "} 0\n", "} 1\n", 1)
	if err := o.delivery(context.Background()); err == nil || err.Error() != "delivery_retrying" {
		t.Fatal(err)
	}
	metrics = strings.Replace(metrics, "} 3", "} 5", 1)
	if err := o.delivery(context.Background()); err != nil {
		t.Fatal(err)
	}
	metrics = strings.Replace(metrics, "buffer_size_events{component_id=\"central\"} 2", "buffer_size_events{component_id=\"central\"} 0", 1)
	metrics += "vector_component_errors_total{component_id=\"probe_central\"} 1\n"
	for range 2 {
		if err := o.delivery(context.Background()); err == nil || err.Error() != "delivery_retrying" {
			t.Fatal(err)
		}
	}
	metrics += "vector_component_sent_events_total{component_id=\"probe_central\"} 1\n"
	if err := o.delivery(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Run("復旧後のバッファ待ち", func(t *testing.T) {
		checkDeliveryRecovery(t, o.vector, o.vectorStarted, func(next string) { metrics = next })
	})
}

// 同じ起動IDのまま配送先ごとの累計を進め、判定と実際に出力された状態変化を照合する。
func checkDeliveryRecovery(t *testing.T, client *http.Client, start string, setMetrics func(string)) {
	var reasons []string
	o := observer{vector: client, vectorStarted: start, previous: map[string]string{}, emit: func(row map[string]any) {
		if row["event"] == "logging_delivery" {
			reasons = append(reasons, row["reason"].(string))
		}
	}}
	type counters struct{ sent, failures, queued, discarded int }
	metrics := func(id string, c counters) string {
		return fmt.Sprintf(`vector_component_sent_events_total{component_id="%[1]s"} %[2]d
vector_component_errors_total{component_id="%[1]s"} %[3]d
vector_buffer_size_events{component_id="%[1]s"} %[4]d
vector_component_discarded_events_total{component_id="%[1]s"} %[5]d
`, id, c.sent, c.failures, c.queued, c.discarded)
	}
	normal, probe := counters{sent: 1}, counters{sent: 1}
	check := func(want string) {
		t.Helper()
		setMetrics("vector_buffer_max_size_bytes{component_id=\"central\"} 10\nvector_buffer_max_size_bytes{component_id=\"probe_central\"} 10\n" + metrics("central", normal) + metrics("probe_central", probe))
		got := "available"
		if err := o.delivery(context.Background()); err != nil {
			got = err.Error()
		}
		if got != want {
			t.Fatalf("normal=%v probe=%v got=%s want=%s", normal, probe, got, want)
		}
	}
	check("available")
	probe.failures++
	check("delivery_retrying")
	probe.sent++
	check("available")
	probe.queued++
	check("available")
	probe.sent++
	probe.queued = 0
	check("available")
	normal.failures++
	normal.queued++
	check("delivery_retrying")
	probe.sent++
	check("delivery_retrying")
	normal.sent++
	normal.queued = 0
	check("available")
	normal.queued++
	check("available")
	normal.queued = 0
	normal.sent++
	check("available")
	probe.failures++
	check("delivery_retrying")
	normal.sent++
	check("delivery_retrying")
	probe.discarded++
	check("delivery_discarded")
	check("available")
	if strings.Join(reasons, ",") != "available,delivery_retrying,available,delivery_retrying,available,delivery_retrying,delivery_discarded,available" {
		t.Fatal(reasons)
	}
}

func containsEvent(rows []map[string]any, event string) bool {
	for _, row := range rows {
		if row["event"] == event {
			return true
		}
	}
	return false
}

// 配送件数の変化だけでは出力せず、監視失敗と復旧は次の要約時刻を待たない。
func TestDeliverySummaryAndSeverity(t *testing.T) {
	var rows []map[string]any
	o := observer{previous: map[string]string{}, emit: func(row map[string]any) { rows = append(rows, row) }}
	start := time.Unix(1000, 0).UTC()
	values := map[string]float64{"sent_events": 10}
	for i := 0; i <= 60; i++ {
		values["sent_events"] = float64(10 + i)
		o.reportDelivery(start.Add(time.Duration(i)*5*time.Second), values, nil)
	}
	if len(rows) != 2 || rows[1]["outcome"] != "summary" || rows[1]["sent_count"] != float64(60) {
		t.Fatal(rows)
	}
	err := fmt.Errorf("delivery_retrying")
	o.reportDelivery(start.Add(305*time.Second), values, err)
	o.failure("logging_delivery", err)
	o.reportDelivery(start.Add(310*time.Second), values, nil)
	o.failure("logging_delivery", nil)
	if len(rows) != 6 || rows[2]["level"] != "error" || rows[3]["level"] != "error" || rows[5]["level"] != "info" {
		t.Fatal(rows)
	}
}
