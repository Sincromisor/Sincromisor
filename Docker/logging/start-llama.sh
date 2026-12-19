#!/bin/sh
# 本文を止める場合は下流の推論エラーにも本文を残さず、稼働状況はhealthcheckで監視する。
# ponytail: 無効時は推論詳細も失う。本文を含まない公式出力が提供されたら限定して有効化する。
set -eu

fail_config() {
    printf '{"level":"error","event":"configuration_invalid","message":"%s"}\n' "$1" >&2
    exit 1
}

validate_int_range() {
    name="$1"
    val="$2"
    min="$3"
    max="$4"
    # シェル算術オーバーフローを防ぐため、桁数（1〜6桁）と数字文字を先に検証する。
    case "$val" in
        ""|*[!0-9]*|???????*) fail_config "${name}: expected integer in ${min}..${max}" ;;
    esac
    if [ "$val" -lt "$min" ] || [ "$val" -gt "$max" ]; then
        fail_config "${name}: expected integer in ${min}..${max}"
    fi
}

validate_cache_type() {
    name="$1"
    val="$2"
    case "$val" in
        f32|f16|bf16|q8_0|q4_0|q4_1|iq4_nl|q5_0|q5_1) ;;
        *) fail_config "${name}: unsupported KV cache type" ;;
    esac
}

# 推論オプションの不正値を起動前に明示的に拒否する。
flash_attn="${SINCRO_LLAMA_FLASH_ATTN-on}"
cache_type_k="${SINCRO_LLAMA_CACHE_TYPE_K-q8_0}"
cache_type_v="${SINCRO_LLAMA_CACHE_TYPE_V-q8_0}"
batch_size="${SINCRO_LLAMA_BATCH_SIZE-512}"
ubatch_size="${SINCRO_LLAMA_UBATCH_SIZE-256}"
gpu_layers="${SINCRO_LLAMA_GPU_LAYERS-99}"

case "$flash_attn" in
    on|off|auto) ;;
    *) fail_config "SINCRO_LLAMA_FLASH_ATTN: expected on, off, or auto" ;;
esac
validate_cache_type "SINCRO_LLAMA_CACHE_TYPE_K" "$cache_type_k"
validate_cache_type "SINCRO_LLAMA_CACHE_TYPE_V" "$cache_type_v"
# llama.cppはFlash Attention無効時のVキャッシュ量子化を拒否するため、起動前に明示エラーにする。
if [ "$flash_attn" = "off" ]; then
    case "$cache_type_v" in
        f32|f16|bf16) ;;
        *) fail_config "SINCRO_LLAMA_CACHE_TYPE_V: quantized V cache requires SINCRO_LLAMA_FLASH_ATTN=on or auto" ;;
    esac
fi
validate_int_range "SINCRO_LLAMA_BATCH_SIZE" "$batch_size" 1 65536
validate_int_range "SINCRO_LLAMA_UBATCH_SIZE" "$ubatch_size" 1 65536
if [ "$ubatch_size" -gt "$batch_size" ]; then
    fail_config "SINCRO_LLAMA_UBATCH_SIZE: must be <= SINCRO_LLAMA_BATCH_SIZE"
fi
validate_int_range "SINCRO_LLAMA_GPU_LAYERS" "$gpu_layers" 0 9999
case "${SINCRO_LLAMA_NO_KV_OFFLOAD-false}" in
    true) set -- "$@" --no-kv-offload ;;
    false) ;;
    *) fail_config "SINCRO_LLAMA_NO_KV_OFFLOAD: expected true or false" ;;
esac
sleep_idle_seconds="${SINCRO_LLAMA_SLEEP_IDLE_SECONDS-300}"
validate_int_range "SINCRO_LLAMA_SLEEP_IDLE_SECONDS" "$sleep_idle_seconds" 0 86400
# 0 は無効（llama-server 既定の -1 相当）とし、正の秒数だけ --sleep-idle-seconds を渡す。
if [ "$sleep_idle_seconds" -gt 0 ]; then
    set -- "$@" --sleep-idle-seconds "$sleep_idle_seconds"
fi

# 音声入力には本体と対応する固定投影器を使い、文字入力では自動検出を止める。
. /model-assets.sh
select_model_assets "${SINCRO_LLAMA_MODEL_FILE:-gemma-4-E2B-it-Q4_0.gguf}"
case "${SINCRO_LLAMA_AUDIO_PROBE:-false}" in
    true)
        test -n "$asset_projector"
        set -- "$@" --mmproj "/models/$asset_projector"
        # GPU層数0（CPU実行）時は投影器もGPUへ載せない。
        if [ "$gpu_layers" -eq 0 ]; then
            set -- "$@" --no-mmproj-offload
        fi
        ;;
    false) set -- "$@" --no-mmproj ;;
    *) fail_config "SINCRO_LLAMA_AUDIO_PROBE: expected true or false" ;;
esac
case "${SINCRO_LOG_CONVERSATION_ENABLED-true}" in
    true) exec /app/llama-server "$@" --log-jsonl --log-verbosity 3 ;;
    false) exec /app/llama-server "$@" --log-disable ;;
    *) fail_config "SINCRO_LOG_CONVERSATION_ENABLED: expected true or false" ;;
esac
