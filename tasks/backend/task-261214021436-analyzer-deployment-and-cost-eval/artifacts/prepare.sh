#!/usr/bin/env bash
# 検証用に限定したビルド入力を作る。既存のビルダー定義はそのまま使う。
set -eu
dest=${1:?新規の作業先を指定}
mkdir -m 700 "$dest"
native=sincromisor-server/japanese-analyzer/native/mecari_worker
cp "$native"/{BUILD.bazel,*.cc,*.h} "$dest/"
cp -r sincromisor-server/japanese-analyzer/src/japanese_analyzer "$dest/"
cp -r sincromisor-server/assets/3rd_party/mecari "$dest/notices"
echo '__pycache__' > "$dest/.dockerignore"
cat "$native/Dockerfile.builder" - > "$dest/Dockerfile" <<'DOCKER'

FROM ghcr.io/sincromisor/voice-synthesizer:latest AS runtime
WORKDIR /opt/sincromisor
ENV PYTHONPATH=/opt/sincromisor
COPY japanese_analyzer/ japanese_analyzer/
COPY notices/ notices/
COPY --from=export /mecari_worker /opt/sincromisor/mecari_worker
USER 1001
RUN .venv/bin/python -m japanese_analyzer.mecari.assets models
CMD [".venv/bin/python","-m","japanese_analyzer.mecari","--worker","/opt/sincromisor/mecari_worker","--model","models/mecari_prons_pitch.bin","東京へ行きますか？"]
DOCKER
cat > "$dest/compose.yml" <<'YAML'
services:
    probe:
        image: local.sincromisor.test/voice-synthesizer:task-261214021436-analyzer-deployment-and-cost-eval
        pull_policy: build
        build:
            context: .
            labels:
                dev.sincromisor.ephemeral: "true"
                dev.sincromisor.task: task-261214021436-analyzer-deployment-and-cost-eval
        network_mode: none
        restart: "no"
YAML
