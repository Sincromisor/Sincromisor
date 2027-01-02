// Package doctor は設定・ホスト・稼働状態を照合する。コマンドの生出力は診断結果に含めない。
package doctor

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"sincromisor/config/internal/detect"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/validate"
	"slices"
	"strings"
)

// Options は接続を伴う診断を明示的に選択する。
type Options struct{ Preflight, Distributed, External bool }

// Result は表示形式に依存しない検査結果。異常時だけ次の操作を添える。
type Result struct {
	Check  string `json:"check"`
	Status string `json:"status"`
	Action string `json:"action,omitempty"`
}

// Report は実行順の検査結果を保持する。
type Report []Result

func (r *Report) add(name string, ok bool, level, action string) {
	if ok {
		level = "OK"
		action = ""
	}
	*r = append(*r, Result{name, level, action})
}

// Print は FAIL の有無と出力エラーを分け、JSON へのエラー文の混入を防ぐ。
func (r Report) Print(w io.Writer, asJSON bool) (bool, error) {
	failed := slices.ContainsFunc(r, func(x Result) bool { return x.Status == "FAIL" })
	if asJSON {
		return failed, json.NewEncoder(w).Encode(r)
	}
	for _, x := range r {
		if _, err := fmt.Fprintln(w, x.Status, x.Check, x.Action); err != nil {
			return failed, err
		}
	}
	return failed, nil
}

// Compose の解決結果から必要なポートとサービス名だけを読み取る。
type project struct {
	Name     string
	Services map[string]struct{ Ports []port }
}
type port struct {
	IP        string `json:"host_ip"`
	Published string
	Protocol  string
}
type checks struct {
	Report
	render.Snapshot
	run     detect.Command
	project project
	options Options
	states  map[string]container
	dial    func(context.Context, string) bool
}

// Diagnose は手書き環境でも設定検証を行い、失敗しても独立に判定可能な項目を調べる。
func Diagnose(ctx context.Context, opt Options) Report {
	s, err := render.Read()
	d := checks{Snapshot: s, run: detect.Run, options: opt, dial: reachable}
	if err == nil {
		err = validate.Current(ctx, s)
	}
	action := ""
	if err != nil {
		action = err.Error()
	}
	d.add("設定", err == nil, "FAIL", action)
	d.preflight(ctx, detect.Inspect(ctx, d.run))
	if !opt.Preflight && len(d.project.Services) > 0 {
		d.containers()
		d.consul(ctx)
	}
	if opt.External {
		d.external(ctx)
	}
	return d.Report
}

func (d *checks) containers() {
	for _, name := range slices.Sorted(maps.Keys(d.project.Services)) {
		c := d.states[name]
		ok := c.State == "running" && (c.Health == "healthy" || c.Health == "")
		if strings.HasSuffix(name, "-initializer") || name == "s3-bootstrap" {
			ok = c.State == "exited" && c.ExitCode == 0
		}
		action := "未起動または異常終了。docker compose logs --tail 50 " + name
		if name == "bandog" {
			action = "必須登録の異常を確認。docker compose exec -T bandog cat /services.status"
		}
		if name == "vector" || name == "log-observer" {
			action = "ログ配送を確認。documents/guides/logging-troubleshooting.md"
		}
		d.add("コンテナ "+name, ok, "FAIL", action)
	}
}
