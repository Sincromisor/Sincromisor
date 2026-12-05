#!/bin/sh

set -e

# 登録を行うシェルごとに直前の結果を保持する。VOICEVOXの監視子は初回成功を引き継ぐ。
registration_state=initial
registration_count=0
registration_first=0
registration_last=0

# 登録の応答や任意IDを公開せず、実行段階と終了コードだけを共通ログへ出す。
registration_log() {
    local level=info
    if [ "$3" -ne 0 ]; then level=error; fi
    printf '{"event":"service_registration","stage":"%s","outcome":"%s","level":"%s","exit_code":%s}\n' "$1" "$2" "$level" "$3"
}

# サービスID生成
generate_service_id() {
    local name="$1"
    local port="$2"
    local ipv4
    ipv4="$(hostname -i)"
    echo "${name}_$(hostname)_${ipv4}:${port}"
}

# テンプレート置換
replace_template_vars() {
    local template="$1"
    local id="$2"
    local ipv4="$3"
    sed -e "s/SERVICE_ID/${id}/g" \
        -e "s/SERVICE_IPV4_ADDRESS/${ipv4}/g" \
        "${template}" > "${template}.configured.json"
}

# 安定期間の更新を5分ごと、または状態変化の直前にまとめる。時刻はUnix秒。
registration_flush() {
    if [ "$registration_count" -gt 0 ]; then
        printf '{"event":"service_registration","stage":"register","outcome":"summary","level":"info","success_count":%s,"period_start":%s,"period_end":%s}\n' \
            "$registration_count" "$registration_first" "$registration_last"
        registration_count=0
    fi
}

# 毎回実際に登録し、終了コードを呼び出し側へ返す。安定時だけ個別ログを省く。
register_service() {
    local template="$1" result=0
    consul services register "${template}.configured.json" >/dev/null 2>&1 || result=$?
    if [ "$result" -ne 0 ]; then
        registration_flush
        registration_log register failed "$result"
        registration_state=failed
        return "$result"
    fi
    case "$registration_state" in
        failed) registration_log register recovered 0 ;;
        initial) registration_log register success 0 ;;
        stable)
            registration_last=$(date +%s)
            if [ "$registration_count" -eq 0 ]; then registration_first=$registration_last; fi
            registration_count=$((registration_count + 1))
            if [ $((registration_last - registration_first)) -ge 300 ]; then registration_flush; fi ;;
    esac
    registration_state=stable
}

# Consulサービス登録解除
unregister_service() {
    local id="$1"
    local result=0
    registration_flush
    consul services deregister -id "${id}" >/dev/null 2>&1 || result=$?
    if [ "$result" -ne 0 ]; then
        registration_log deregister failed "$result"
    else
        registration_log deregister success 0
    fi
}

# IPアドレス監視ループ
monitor_ip_and_reregister() {
    local name="$1"
    local port="$2"
    local template="$3"
    local pid="$4"
    local prev_ipv4 cur_ipv4 id

    prev_ipv4="$(hostname -i)"
    id="$(generate_service_id "$name" "$port")"

    while kill -0 "$pid" 2>/dev/null; do
        sleep 30
        cur_ipv4="$(hostname -i)"
        if [ "$cur_ipv4" != "$prev_ipv4" ]; then
            registration_flush
            registration_state=initial
            registration_log address_changed started 0
            unregister_service "$id"
        fi
        id="$(generate_service_id "$name" "$port")"
        replace_template_vars "$template" "$id" "$cur_ipv4"
        register_service "$template"
        prev_ipv4="$cur_ipv4"
    done
}
