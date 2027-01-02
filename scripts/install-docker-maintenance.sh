#!/usr/bin/env bash
# 利用者のsystemdへ現在の検査済みスクリプトだけを配置する。
# ブランチ切替や未確定の編集を日次の削除処理に反映させない。
set -euo pipefail
umask 077

project=$(git rev-parse --show-toplevel)
cd "$project"
runtime=$(command -v node)
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
local_dir="$HOME/.local/lib/sincromisor-maintenance"
state="${XDG_STATE_HOME:-$HOME/.local/state}"
name=sincromisor-docker-maintenance
for path in "$project" "$runtime" "$units" "$local_dir" "$state"; do
    if [[ ! $path =~ ^/[a-zA-Z0-9_./-]+$ ]]; then
        echo "systemdに指定できないパスです" >&2
        exit 1
    fi
done
systemctl --user show-environment >/dev/null
mkdir -p "$units" "$local_dir"
for unit in "$units/$name.service" "$units/$name.timer"; do
    if [[ -e $unit ]] && ! grep -qx '# Sincromisor Docker maintenance' "$unit"; then
        echo "既存のユニットを上書きできません" >&2
        exit 1
    fi
done
install -m 600 scripts/docker-{storage,capacity,images-audit}.mjs "$local_dir/"
cat > "$units/$name.service" <<EOF
# Sincromisor Docker maintenance
[Unit]
Description=Sincromisor の Docker イメージとビルドキャッシュの回収

[Service]
Type=oneshot
WorkingDirectory=$project
Environment=XDG_STATE_HOME=$state
ExecStart=$runtime $local_dir/docker-storage.mjs maintain --apply
UMask=0077
TimeoutStartSec=30min
EOF
cat > "$units/$name.timer" <<EOF
# Sincromisor Docker maintenance
[Unit]
Description=Sincromisor の Docker 保存領域の日次確認

[Timer]
OnCalendar=daily
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemd-analyze --user verify "$units/$name.service" "$units/$name.timer"
systemctl --user daemon-reload
systemctl --user enable --now "$name.timer"
systemctl --user list-timers "$name.timer"
