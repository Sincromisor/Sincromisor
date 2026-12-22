#!/bin/sh
set -eu

# ホスト識別子だけをノード名へ埋め込む。制御文字や空白による引数・設定汚染を拒否する。
case "${SINCRO_LOG_HOST:-}" in
    ''|*[!a-zA-Z0-9_.-]*) echo 'SINCRO_LOG_HOST must be a host identifier' >&2; exit 1 ;;
esac

# 既定のConsul初期化と権限設定を保ちつつ、Docker DNSへの再帰解決でサービス名登録のIP変化へ追随する。
exec /usr/local/bin/docker-entrypoint.sh agent "$@" "-node=agent-${SINCRO_LOG_HOST}" -recursor=127.0.0.11
