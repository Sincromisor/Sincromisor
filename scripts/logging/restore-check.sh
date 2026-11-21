#!/bin/sh
# backup.sh のtarを一時ボリュームへ展開し、復元した行数を返す。
# 使用法: restore-check.sh バックアップ.tar バックアップ元と同じ中央イメージ
set -eu
archive=${1:?バックアップのtarファイルが必要です}
image=${2:?バックアップ元と同じVictoriaLogsイメージが必要です}
if [ "$#" -ne 2 ] || [ ! -f "$archive" ] || [ ! -r "$archive" ]; then
    printf '%s\n' '読取り可能なtarファイルと同じ版の中央イメージを指定してください。' >&2
    exit 1
fi

worker=$(cat <<'WORKER'
storage=/victoria-logs-data
/busybox tar -C "$storage" -xf -
if [ ! -d "$storage/partitions" ]; then
    printf '%s\n' 'バックアップにVictoriaLogsのpartitionsがありません。' >&2
    exit 1
fi

# UTCの日付パーティションは起動直後から保持期間の対象になる。
# 両端に余裕を持たせ、起動待ちがUTC日付の切り替わりをまたいでも保持する。
now=$(/busybox date -u +%s)
past_days=2
future_days=2
for partition in "$storage"/partitions/[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]; do
    [ -d "$partition" ] || continue
    day=${partition##*/}
    year=${day%????}
    month_and_day=${day#????}
    iso_date="$year-${month_and_day%??}-${month_and_day#??}"
    midnight=$(/busybox date -u -d "$iso_date" +%s)
    days=$(( (now - midnight) / 86400 ))
    [ $((days + 2)) -le "$past_days" ] || past_days=$((days + 2))
    [ $((2 - days)) -le "$future_days" ] || future_days=$((2 - days))
done

# シェルが起動した確認用プロセスだけを終了し、Dockerが専用の保存先を回収する。
/victoria-logs-prod -storageDataPath="$storage" -httpListenAddr=127.0.0.1:9428 \
    -retentionPeriod="${past_days}d" -futureRetention="${future_days}d" >/dev/null 2>&1 &
server=$!
stop_server() {
    kill "$server" 2>/dev/null || :
    wait "$server" || :
}
trap stop_server EXIT
trap 'exit 130' HUP INT TERM

url=http://127.0.0.1:9428
remaining=60
until /busybox wget -q -Y off -T 1 -O /dev/null "$url/health" 2>/dev/null; do
    if [ "$remaining" -eq 0 ] || ! kill -0 "$server" 2>/dev/null; then
        printf '%s\n' '確認用VictoriaLogsを起動できませんでした。' >&2
        exit 1
    fi
    remaining=$((remaining - 1))
    /busybox sleep 1
done

# 検索APIで行数だけ読み取り、端末とDockerのログに復元された本文を出さない。
if ! /busybox wget -q -Y off -T 30 -O - "$url/select/logsql/query?query=%2A%20%7C%20stats%20count%28%29%20as%20rows"; then
    printf '%s\n' '復元先の行数を検索できませんでした。' >&2
    exit 1
fi
WORKER
)

# コンテナの自動割当名と匿名ボリュームを使い、稼働中の中央から分離する。
exec docker run --rm --init -i --network none --log-driver none --pull never \
    --volume /victoria-logs-data --entrypoint /busybox -- "$image" sh -eu -c "$worker" < "$archive"
