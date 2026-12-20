#!/bin/bash
# 起動ごとに前回の正常状態を無効化してからVectorを起動する。
# log-observerはDocker inspectを使わず、healthcheckがAPIとFluent受信口を確認するまで収集可能としない。
set -eu
state=/var/lib/vector/collector-health.json
start_id=$(cat /proc/sys/kernel/random/uuid)
printf '{"start_id":"%s","checked_at":"","healthy":false,"reason":"starting"}\n' "$start_id" > "$state.tmp"
mv "$state.tmp" "$state"
# Vector自身のinternal_logsにも他サービスと同じ64文字コンテナIDを付与する。取得不能時のみhostnameを使う。
container_id=$(sed -n 's|.*/containers/\([0-9a-f]\{64\}\)/.*|\1|p' /proc/self/mountinfo 2>/dev/null | head -n 1 || true)
if [[ -z "$container_id" ]]; then
    container_id=$(hostname 2>/dev/null || printf 'vector')
fi
export SINCRO_VECTOR_CONTAINER_ID="$container_id"
exec /usr/bin/vector "$@"
