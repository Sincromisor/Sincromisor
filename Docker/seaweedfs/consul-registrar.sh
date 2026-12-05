#!/bin/sh

# S3の到達状態に合わせてConsulの登録を更新し、操作結果を個別に判定する。
TAGS_JSON=$(printf '%s' "${SERVICE_TAGS}" |
	awk -F',' '{printf "[\"%s\"", $1; for(i=2;i<=NF;i++) printf ",\"%s\"", $i; printf "]"}')

cat >/tmp/register.json <<'JSON'
{
    "ID": "__ID__",
    "Name": "__NAME__",
    "Address": "__ADDRESS__",
    "Port": __PORT__,
    "Tags": __TAGS__,
    "Check": {
    "TCP": "__ADDRESS__:__PORT__",
    "Interval": "10s",
    "Timeout": "2s",
    "DeregisterCriticalServiceAfter": "1m"
    }
}
JSON

sed -i \
	-e "s/__ID__/${SERVICE_ID}/g" \
	-e "s/__NAME__/${SERVICE_NAME}/g" \
	-e "s/__ADDRESS__/${SERVICE_ADDRESS}/g" \
	-e "s/__PORT__/${SERVICE_PORT}/g" \
	-e "s/__TAGS__/${TAGS_JSON}/g" \
	/tmp/register.json

# 同じ到達状態で成功した操作だけをまとめる。期間の両端はUnix秒。
previous=""
previous_result=0
count=0
flush_summary() {
	if [ "$count" -gt 0 ]; then
		printf '{"event":"service_registration","stage":"%s","outcome":"summary","level":"info","success_count":%s,"period_start":%s,"period_end":%s}\n' \
			"$previous" "$count" "$first" "$last"
		count=0
	fi
}

while true; do
	reach_code=0
	curl -fsS "http://${SERVICE_ADDRESS}:${SERVICE_PORT}/status" >/dev/null 2>&1 || reach_code=$?
	if [ "$reach_code" -eq 0 ]; then
		stage=register
		reach=reachable
		level=info
	else
		stage=deregister
		reach=unreachable
		level=warn
	fi
	if [ "$stage" != "$previous" ]; then
		flush_summary
		printf '{"event":"service_registration","stage":"reachability","outcome":"%s","level":"%s","exit_code":%s}\n' "$reach" "$level" "$reach_code"
	fi

	result=0
	if [ "$stage" = register ]; then
		curl -fsS -X PUT "${CONSUL_HTTP_ADDR}/v1/agent/service/register" --data-binary @/tmp/register.json >/dev/null 2>&1 || result=$?
	else
		curl -fsS -X PUT "${CONSUL_HTTP_ADDR}/v1/agent/service/deregister/${SERVICE_ID}" >/dev/null 2>&1 || result=$?
	fi

	if [ "$result" -ne 0 ] || [ "$stage" != "$previous" ] || [ "$previous_result" -ne 0 ]; then
		flush_summary
		level=info
		outcome=success
		if [ "$result" -ne 0 ]; then
			level=error
			outcome=failed
		elif [ "$previous_result" -ne 0 ]; then
			outcome=recovered
		fi
		printf '{"event":"service_registration","stage":"%s","outcome":"%s","level":"%s","exit_code":%s}\n' "$stage" "$outcome" "$level" "$result"
	else
		last=$(date +%s)
		if [ "$count" -eq 0 ]; then first=$last; fi
		count=$((count+1))
		if [ $((last-first)) -ge 300 ]; then flush_summary; fi
	fi
	previous=$stage
	previous_result=$result
	sleep "${PERIOD_SECONDS}"
done
