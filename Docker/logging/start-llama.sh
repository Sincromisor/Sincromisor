#!/bin/sh
# 本文を止める場合は下流の推論エラーにも本文を残さず、稼働状況はhealthcheckで監視する。
# ponytail: 無効時は推論詳細も失う。本文を含まない公式出力が提供されたら限定して有効化する。
set -eu
# 音声入力には本体と対応する固定投影器を使い、文字入力では自動検出を止める。
. /model-assets.sh
select_model_assets "${SINCRO_LLAMA_MODEL_FILE:-gemma-4-E2B-it-Q4_0.gguf}"
case "${SINCRO_LLAMA_AUDIO_PROBE:-false}" in
    true) test -n "$asset_projector"; set -- "$@" --mmproj "/models/$asset_projector" ;;
    false) set -- "$@" --no-mmproj ;;
    *) exit 1 ;;
esac
case "${SINCRO_LOG_CONVERSATION_ENABLED-true}" in
    true) exec /app/llama-server "$@" --log-jsonl --log-verbosity 3 ;;
    false) exec /app/llama-server "$@" --log-disable ;;
    *) printf '%s\n' '{"level":"error","event":"configuration_invalid","message":"SINCRO_LOG_CONVERSATION_ENABLED: expected true or false"}' >&2; exit 1 ;;
esac
