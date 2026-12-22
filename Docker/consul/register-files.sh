#!/bin/sh
set -eu

# 引数で受け取ったサービス定義JSONを共有consul-agentへ登録し、以後も定期的に同期する。
if [ "$#" -eq 0 ]; then
    echo 'service definition json path is required' >&2
    exit 1
fi

timer=""
cleanup() {
    if [ -n "$timer" ]; then
        kill "$timer" 2>/dev/null || true
        wait "$timer" 2>/dev/null || true
    fi
    exit 0
}
trap cleanup TERM INT

register_once() {
    consul services register "$@" >/dev/null
}

rm -f /tmp/registered
i=0
until register_once "$@"; do
    i=$((i + 1))
    if [ "$i" -ge 30 ]; then
        echo 'failed to register services to consul-agent' >&2
        exit 1
    fi
    sleep 1
done
: > /tmp/registered

# 対象サービス停止中も登録を維持するため、終了時にderegisterは行わない。
while true; do
    sleep 60 &
    timer=$!
    wait "$timer"
    timer=""
    register_once "$@" || true
done
