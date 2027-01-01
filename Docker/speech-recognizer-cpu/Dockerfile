# syntax=docker/dockerfile:1
FROM rust:1.101.0-bookworm AS tinyasr-assets

# 固定版ライブラリとモデルだけを実行イメージへ渡す。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update && \
    apt-get install --no-install-recommends -y ca-certificates git python3
COPY ./sincromisor-server/speech-recognizer-cpu/native/tinyasr/build.sh /tmp/build-tinyasr.sh
RUN sh /tmp/build-tinyasr.sh /opt/tinyasr
COPY ./sincromisor-server/speech-recognizer-cpu/src/speech_recognizer_cpu/tinyasr_assets.py /tmp/tinyasr_assets.py
RUN python3 /tmp/tinyasr_assets.py /opt/tinyasr

FROM ubuntu:24.04 AS runtime

LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy
ENV SINCROMISOR_CONF=/opt/sincromisor/config.yml

ENV SINCRO_RECOGNIZER_HOST=0.0.0.0
ENV SINCRO_RECOGNIZER_PORT=8003
ENV SINCRO_RECOGNIZER_PUBLIC_BIND_HOST=speech-recognizer-cpu
ENV SINCRO_RECOGNIZER_PUBLIC_BIND_PORT=8003
ENV SINCRO_CONSUL_AGENT_HOST=consul-agent
ENV SINCRO_CONSUL_AGENT_PORT=8500

WORKDIR ${SINCRO_USER_DIR}

RUN useradd -u 1001 -s /bin/bash -d ${SINCRO_USER_DIR} ${SINCRO_USER_ID} && \
    mkdir -p ${SINCRO_USER_DIR}/.cache/uv ${SINCRO_USER_DIR}/sincromisor-server && \
    chown -R ${SINCRO_USER_ID}:${SINCRO_USER_ID} ${SINCRO_USER_DIR}

# curl: ComposeのHTTP死活確認
# 基底イメージの自動削除を解除し、取得済みdebを排他キャッシュへ保持する。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update \
    && apt-get install --no-install-recommends -y ca-certificates curl opus-tools

USER ${SINCRO_USER_ID}
# ビルドツールの更新で依存導入が変わらないよう、公式バイナリの版を固定する。
COPY --from=ghcr.io/astral-sh/uv:0.13.15 --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    /uv /uvx ${SINCRO_USER_DIR}/.local/bin/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./pyproject.toml \
    ./uv.lock \
    ./.python-version \
    ./README.md \
    ${SINCRO_USER_DIR}/

# 全ワークスペースのメタデータを先に配置し、依存の導入層を再利用する。
COPY --parents --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} sincromisor-server/*/pyproject.toml sincromisor-server/*/README.md ${SINCRO_USER_DIR}/

# ロックの整合性を検証し、外部依存だけを導入する。
# ソース未配置のワークスペースは後段で導入する。
RUN --mount=type=cache,id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --no-install-workspace --group speech-recognizer-cpu

# 対象サービスと共通パッケージだけを配置し、他サービスの変更と依存同期を分離する。
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-config \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-config
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-models \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-models
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-recognizer-cpu \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-cpu
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-recognizer \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-recognizer
# TinyASRとモデルのライセンスを配置する。
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/assets/3rd_party/tinyasr \
    ${SINCRO_USER_DIR}/sincromisor-server/assets/3rd_party/tinyasr

# ソース配置後もロックを検証してワークスペースを導入する。
RUN --mount=type=cache,id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --group speech-recognizer-cpu

WORKDIR ${SINCRO_USER_DIR}/sincromisor-server

# 固定ハッシュを検証済みのモデルとライブラリでオフライン起動する。
COPY --link --from=tinyasr-assets --chown=1001:1001 /opt/tinyasr \
    ${SINCRO_USER_DIR}/models/tinyasr
ENV SINCRO_CPU_RECOGNIZER_MODEL_DIR=/opt/sincromisor/models/tinyasr
EXPOSE 8003
CMD ["uv", "run", "--no-sync", "python", "-m", "speech_recognizer_cpu.process"]
