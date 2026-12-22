#!/bin/sh
set -eu

# 設定ファイルへ埋めるホスト識別子はJSON制御文字を受け入れない。
case "${SINCRO_LOG_HOST:-}" in
    ''|*[!a-zA-Z0-9_.-]*) echo 'SINCRO_LOG_HOST must be a host identifier' >&2; exit 1 ;;
esac

cat > /tmp/collector.json <<CONFIG
{"services":[
{"id":"SincroLogCollector_${SINCRO_LOG_HOST}","name":"SincroLogCollector","address":"vector","port":8686,"check":{"http":"http://log-observer:8687/collector","interval":"10s","timeout":"5s"}},
{"id":"SincroLogObserver_${SINCRO_LOG_HOST}","name":"SincroLogObserver","address":"log-observer","port":8687,"check":{"http":"http://log-observer:8687/health","interval":"10s","timeout":"5s"}},
{"id":"SincroLogRouter_${SINCRO_LOG_HOST}","name":"SincroLogRouter","address":"log-router","port":8080,"check":{"http":"http://log-router:8080/health","interval":"10s","timeout":"5s"}}
]}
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
until consul services register /tmp/collector.json >/dev/null; do
    i=$((i + 1))
    if [ "$i" -ge 30 ]; then
        echo 'failed to register log collector services to consul-agent' >&2
        exit 1
    fi
    sleep 1
done
: > /tmp/registered

# 収集側停止中も登録を維持するため、終了時にderegisterは行わない。
while true; do
    sleep 60 &
    timer=$!
    wait "$timer"
    timer=""
    consul services register /tmp/collector.json >/dev/null || true
done
