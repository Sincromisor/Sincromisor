#!/bin/sh
set -eu

# ホスト識別子と広告先だけを設定へ埋める。引用符・改行による設定注入を拒否する。
case "${SINCRO_LOG_HOST:-}" in
    ''|*[!a-zA-Z0-9_.-]*) echo 'SINCRO_LOG_HOST must be a host identifier' >&2; exit 1 ;;
esac
case "${SINCRO_LOG_PUBLIC_HOST:-}" in
    ''|*[!a-zA-Z0-9.-]*) echo 'SINCRO_LOG_PUBLIC_HOST must be an IPv4 address or DNS name' >&2; exit 1 ;;
esac

cat > /tmp/logs.json <<CONFIG
{"service":{"id":"SincroLogs_${SINCRO_LOG_HOST}","name":"SincroLogs","address":"${SINCRO_LOG_PUBLIC_HOST}","port":9428,"check":{"http":"http://victoria-logs:9428/health","interval":"10s","timeout":"5s"}}}
CONFIG

timer=""
cleanup() {
    if [ -n "$timer" ]; then
        kill "$timer" 2>/dev/null || true
        wait "$timer" 2>/dev/null || true
    fi
    exit 0
}
trap cleanup TERM INT

rm -f /tmp/registered
i=0
until consul services register /tmp/logs.json >/dev/null; do
    i=$((i + 1))
    if [ "$i" -ge 30 ]; then
        echo 'failed to register SincroLogs to consul-agent' >&2
        exit 1
    fi
    sleep 1
done
: > /tmp/registered

# 中央ログ停止中も登録を維持するため、終了時にderegisterは行わない。
while true; do
    sleep 60 &
    timer=$!
    wait "$timer"
    timer=""
    consul services register /tmp/logs.json >/dev/null || true
done
