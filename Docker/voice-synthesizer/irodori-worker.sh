#!/bin/sh
# 準備済みの重みを検証してから起動し、欠損時にworkerが外部へ取得しに行くのを防ぐ。
set -eu
cd "${XDG_CACHE_HOME:?}/speech.cpp/models"
model=4f490910588f6ca63165a397c822f7435d438830bbcbb68b36682c96b163d507
decoder=33e334342605e2ae3374aea0a0da0b47a51da34c9f883fe07278762a8584db35
printf '%s  %s\n' "$model" "sakasegawa--Irodori-TTS-v5-Small-MF-GGUF/$model/Irodori-TTS-1.3B-MF-v5-Q8_0.gguf" | sha256sum -c --status
case "$1" in
    fast-24k)
        # 配布元の重みを公式ツールがGGUFに変換した後のハッシュ。
        printf '%s  %s\n' 028131a0b7e32c63454a33122a89f585383e84fc6d8dac38aaa89472448ee257 \
            "Aratako--Semantic-DACVAE-Japanese-32dim-Fast-Decoder/$decoder/fast-24k.gguf" | sha256sum -c --status ;;
    original) ;;
    *) exit 2 ;;
esac
codec="$1"
shift
exec /opt/irodori/irodori-cpu worker irodori-tts-v5-mf:q8_0 --codec-decoder "$codec" "$@"
