#!/bin/sh
# 評価済みのTinyASRソースからC APIの共有ライブラリだけを再現する。
set -eu

revision=82df8aaa266baacd80f54f80459028dd24e55b31
if [ "$#" -ne 1 ]; then
    echo "Usage: sh build.sh OUTPUT_DIRECTORY" >&2
    exit 2
fi

mkdir -p "$1"
output_directory=$(cd "$1" && pwd)
build_directory=$(mktemp -d)
trap 'rm -rf "$build_directory"' EXIT
trap 'exit 1' HUP INT TERM

# 巨大なモデル群は別の固定資材取得処理が担当する。
git init -q "$build_directory/source"
git -C "$build_directory/source" sparse-checkout set src
git -C "$build_directory/source" remote add origin https://github.com/dkaraush/tinyasr.git
git -C "$build_directory/source" fetch --depth 1 --filter=blob:none origin "$revision"
git -C "$build_directory/source" checkout --detach -q FETCH_HEAD
test "$(git -C "$build_directory/source" rev-parse HEAD)" = "$revision"

cd "$build_directory/source"
export CARGO_TARGET_DIR="$build_directory/target"
cargo rustc --offline --release --features c-api --lib --crate-type cdylib
case "$(uname -s)" in
    Linux) library=libtinyasr.so ;;
    Darwin) library=libtinyasr.dylib ;;
    *) echo "Unsupported TinyASR build host" >&2; exit 1 ;;
esac
cp "$CARGO_TARGET_DIR/release/$library" "$output_directory/$library"
