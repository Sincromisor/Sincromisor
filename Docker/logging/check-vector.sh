#!/bin/bash
# VectorのHTTP API生存とFluent TCP受信口の待受を確認し、固定語彙の状態ファイルを原子的に更新する。
# ログ本文や秘密情報をhealthcheck出力・状態ファイルへ複製しない。外側のtimeoutで全体を制限する。
set -eu
# 前景の確認処理を待ってからTERMを処理し、timeoutの強制終了までプロセス群を維持する。
trap 'exit 143' TERM
state=/var/lib/vector/collector-health.json
api_port=${SINCRO_VECTOR_API_PORT:-8686}
fluent_port=${SINCRO_VECTOR_FLUENT_PORT:-24224}
start_id=$(sed -n 's/.*"start_id":"\([0-9a-f-]*\)".*/\1/p' "$state" 2>/dev/null | head -n 1)
# 状態ファイルはlog-observerだけが読み、診断出力には固定理由だけを返す。
write_state() {
    now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    printf '{"start_id":"%s","checked_at":"%s","healthy":%s,"reason":"%s"}\n' "$start_id" "$now" "$1" "$2" > "$state.tmp"
    mv "$state.tmp" "$state"
}
fail() { write_state false "$1"; printf '%s\n' "$1"; exit 1; }
[[ "$start_id" =~ ^[0-9a-f-]{36}$ ]] || fail state_invalid
if ! { exec 3<>"/dev/tcp/127.0.0.1/$api_port"; } 2>/dev/null; then fail vector_unavailable; fi
printf 'GET /health HTTP/1.0\r\nHost: localhost\r\n\r\n' >&3
IFS= read -r response <&3 || fail vector_unavailable
[[ "$response" == *' 200 '* ]] || fail vector_unavailable
exec 3<&- 3>&-
# HTTP APIだけ正常でも、Fluent受信ポートが閉じている状態は収集不能と判定する。
if ! { exec 4<>"/dev/tcp/127.0.0.1/$fluent_port"; } 2>/dev/null; then fail fluent_input_unavailable; fi
exec 4<&- 4>&-
write_state true available
printf 'fluent_available\n'
