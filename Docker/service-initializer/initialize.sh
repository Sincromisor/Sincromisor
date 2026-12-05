#!/bin/sh
# Composeの初回準備を担う。モデル検証失敗時は依存サービスを起動させない。
set -eu

# 全終了経路を固定段階と終了コードで記録する。秘密・モデル名・コマンド出力は含めない。
stage=arguments
log_state() {
    printf '{"event":"initializer","stage":"%s","outcome":"%s","exit_code":%s}\n' "$stage" "$1" "$2"
}
finish() {
    result=$?
    if [ "$result" -eq 0 ]; then log_state success 0; else log_state failed "$result"; fi
}
trap finish EXIT
log_state started 0

# 秘密値は専用ボリュームで一度だけ生成する。配下を共有するサービスのUIDは異なる。
generate_secret() {
    stage=secret_validate
    if [ ! -e "$1" ]; then
        stage=secret_permissions
        test -w "$(dirname "$1")"
        stage=secret_generate
        umask 077
        od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$1.part"
        chmod 444 "$1.part"
        mv "$1.part" "$1"
    else
        log_state reused 0
    fi
    stage=secret_validate
    test "$(wc -c < "$1")" -ge 32
}

# 固定版の本体・投影器は既存ファイルも照合し、取得したファイルは照合後に配置する。
verify_asset() {
    if [ ! -e "$1" ]; then
        stage=model_download
        log_state started 0
        curl --fail --location --retry 2 --connect-timeout 30 \
            --silent --show-error --output "$1.part" \
            "https://huggingface.co/$3/resolve/$4/$1"
        stage=model_checksum
        echo "$2  $1.part" | sha256sum -c > /dev/null 2>&1
        stage=model_install
        chmod 644 "$1.part"
        mv "$1.part" "$1"
    else
        stage=model_checksum
        echo "$2  $1" | sha256sum -c > /dev/null 2>&1
        log_state reused 0
    fi
}

case "${1:?初期化対象が必要です}" in
    services)
        # Dockerが作る空の保存先を認識サービスのUIDへ渡す。既存内容は変更しない。
        stage=cache_permissions
        if [ "$(stat -c %u /cache)" = 0 ]; then
            chown 1001:1001 /cache
        fi
        generate_secret /auth/token
        ;;
    s3)
        # AgentServerのトークンとは別のボリュームへ保存する。
        generate_secret /auth/secret
        ;;
    llama)
        stage=model_directory
        cd /models
        model=${SINCRO_LLAMA_MODEL_FILE:-gemma-4-E2B-it-Q4_0.gguf}
        # 未登録の資産や別名の不一致は、既存ファイルを残して起動を拒否する。
        stage=model_name
        . /model-assets.sh
        select_model_assets "$model"
        audio=${SINCRO_LLAMA_AUDIO_PROBE:-false}
        case "$audio" in true|false) ;; *) exit 1 ;; esac
        if [ "$audio" = true ]; then test -n "$asset_projector"; fi
        verify_asset "$model" "$asset_sha" "$asset_repo" "$asset_revision"
        if [ "$audio" = true ]; then
            verify_asset "$asset_projector" "$asset_projector_sha" "$asset_repo" "$asset_revision"
        fi
        ;;
    *) echo '初期化対象が不正です。' >&2; exit 1 ;;
esac
