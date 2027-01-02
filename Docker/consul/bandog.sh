#!/bin/sh

# Consulの死活確認で利用可能とされたサービスをDNSで監視する。
# 配置ホストのプロファイルによらず、選択した会話バックエンドに必要なサービスを監視する。
# DNS接続先はcompose/consul-server.ymlから渡す。
consul_dns_check(){
    nslookup -type=A "${1}.service.consul." "${CONSUL_DNS_ADDR}" >/dev/null 2>&1
}

# 配置はRTCと同じ値を使い、未対応値では正常な監視結果を出さない。
case "${SINCRO_RECOGNIZER_LAYOUT:-current}" in
    current) recognizers="SpeechRecognizer" ;;
    cpu-chat|cpu-sincro|cpu-all) recognizers="SpeechRecognizerCPU" ;;
    *) echo 1 > /services.status; echo "unknown recognizer layout" >&2; exit 1 ;;
esac

# 外部の推論先へ定期リクエストを送らず、手元の会話サービスまでを監視する。
case "${SINCRO_LLM_ENGINE:-llama}" in
    llama) chat_services="AgentServer LlamaServer" ;;
    external) chat_services="AgentServer" ;;
    *) echo 1 > /services.status; echo "unknown LLM engine" >&2; exit 1 ;;
esac

# worker は外部の作業エージェントを使用するため、同梱の会話用LLM基盤は必須にしない。
case "${SINCRO_CHAT_BACKEND:-specialist}" in
    specialist|family) : ;;
    worker) chat_services="" ;;
    *) echo 1 > /services.status; echo "unknown chat backend" >&2; exit 1 ;;
esac

# シンクロ専用構成ではチャット用サービスの登録を待たない。
if [ "${SINCRO_RECOGNIZER_LAYOUT:-current}" = cpu-sincro ]; then
    chat_services=""
fi

# 常駐子は音声合成サービスの死活確認に含まれる。
case "${SINCRO_SYNTHESIZER_ENGINE:-voicevox}" in
    voicevox) synthesis_services="SincroVoiceVox" ;;
    irodori|chibi) synthesis_services="" ;;
    *) echo 1 > /services.status; echo "unknown synthesizer engine" >&2; exit 1 ;;
esac

# 保存を使う側があるときだけ、その保存先の登録を待つ。
storage_services="SincroRedis SincroS3"
if [ "${SINCRO_SYNTHESIZER_CACHE_POLICY:-all}" = off ]; then
    case "${SINCRO_RECOGNIZER_STORAGE:-}" in
        off|local) storage_services="" ;;
        *) storage_services="SincroS3" ;;
    esac
fi

# 固定サービス名だけをJSONへ埋め、配置ホストは収集側が付ける。
# 前回値は一時ファイルに保持し、再起動後は全対象を初回として記録する。
state_dir=$(mktemp -d)
trap 'rm -rf "$state_dir"' EXIT
while true; do
    SERVICE_FAILURE=0
    for service in consul RTCSignalingServer SincroFrontend $storage_services \
        $synthesis_services SpeechExtractor $recognizers TextProcessor VoiceSynthesizer \
        $chat_services SincroLogCollector SincroLogRouter SincroLogs SincroLogObserver; do
        status=passing
        if ! consul_dns_check "$service"; then
            status=critical
            SERVICE_FAILURE=$((SERVICE_FAILURE + 1))
        fi
        previous=$(cat "$state_dir/$service" 2>/dev/null || true)
        if [ "$status" != "$previous" ]; then
            printf '{"timestamp":"%s","level":"info","event":"bandog_dns","message":"DNS service status","target_service":"%s","status":"%s"}\n' \
                "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$service" "$status"
            printf '%s' "$status" > "$state_dir/$service"
        fi
    done
    # 既存の失敗件数による死活判定を維持する。
    echo "${SERVICE_FAILURE}" > /services.status
    sleep 10
done
