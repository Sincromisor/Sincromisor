#!/usr/bin/env bash
# Ubuntu 24.04ビルダーでMecari常駐ワーカーをビルドし、出力先ディレクトリへ単一バイナリを配置する。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUTPUT_DIR="${1:-${SCRIPT_DIR}/../../../../work.agents/mecari-build}"

mkdir -p "${OUTPUT_DIR}"

docker buildx build \
  --file "${SCRIPT_DIR}/Dockerfile.builder" \
  --target export \
  --output "type=local,dest=${OUTPUT_DIR}" \
  "${SCRIPT_DIR}"

chmod 0755 "${OUTPUT_DIR}/mecari_worker"
echo "Built: ${OUTPUT_DIR}/mecari_worker"
sha256sum "${OUTPUT_DIR}/mecari_worker"
