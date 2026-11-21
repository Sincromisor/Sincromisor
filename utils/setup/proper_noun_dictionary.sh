#!/bin/sh
# 認識サービスが辞書を読めるように、配置先の権限を整える。
set -eu

script_dir="$(CDPATH= cd -- "$(dirname "$0")" && pwd)"
repo_root="$(CDPATH= cd -- "${script_dir}/../.." && pwd)"
target="${1:-${repo_root}/volumes/proper-noun-dictionaries}"
case "$target" in
    /*) ;;
    *) target="${repo_root}/${target}" ;;
esac

if [ "$#" -eq 0 ]; then
    mkdir -p "$target"
fi
if [ -d "$target" ]; then
    find "$target" -type d -exec chmod 755 {} +
    find "$target" -type f -name '*.csv' -exec chmod 644 {} +
elif [ -f "$target" ]; then
    chmod 755 "$(dirname "$target")"
    chmod 644 "$target"
else
    echo "辞書ファイルまたはディレクトリが見つかりません: $target" >&2
    exit 1
fi
