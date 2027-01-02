# syntax=docker/dockerfile:1
FROM ubuntu:26.04 AS synthesis-base

LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy
ENV SINCROMISOR_CONF=/opt/sincromisor/config.yml

ENV SINCRO_SYNTHESIZER_HOST=0.0.0.0
ENV SINCRO_SYNTHESIZER_PORT=8005
ENV SINCRO_SYNTHESIZER_PUBLIC_BIND_HOST=voice-synthesizer
ENV SINCRO_SYNTHESIZER_PUBLIC_BIND_PORT=8005
ENV SINCRO_CONSUL_AGENT_HOST=consul-agent
ENV SINCRO_CONSUL_AGENT_PORT=8500
ENV SINCRO_SYNTHESIZER_VOICEVOX_DEFAULT_STYLE_ID=0

WORKDIR ${SINCRO_USER_DIR}

RUN useradd -u 1001 -s /bin/bash -d ${SINCRO_USER_DIR} ${SINCRO_USER_ID} && \
    mkdir -p ${SINCRO_USER_DIR}/.cache/uv ${SINCRO_USER_DIR}/sincromisor-server && \
    chown -R ${SINCRO_USER_ID}:${SINCRO_USER_ID} ${SINCRO_USER_DIR}

# curl: ComposeのHTTP死活確認
# opus-tools: 合成した音声のキャッシュに利用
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
    uv sync --locked --no-install-workspace --group voice-synthesizer

# 対象サービスと共通パッケージだけを配置し、他サービスの変更と依存同期を分離する。
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-config \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-config
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-models \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-models
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/voice-synthesizer \
    ${SINCRO_USER_DIR}/sincromisor-server/voice-synthesizer

# ソース配置後もロックを検証してワークスペースを導入する。
RUN --mount=type=cache,id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --group voice-synthesizer

WORKDIR ${SINCRO_USER_DIR}/sincromisor-server

ENV SINCRO_SYNTHESIZER_QUERY_SOURCE=japanese_analyzer

# 起動時は対象グループを含む導入済み環境をそのまま使う。
CMD ["uv", "run", "--no-sync", "voice-synthesizer/VoiceSynthesizerProcess.py"]

# Linux x64向け。重みは配備時に別途用意し、通常の合成サービスには同梱しない。
FROM synthesis-base AS irodori
USER root
RUN mkdir /opt/irodori && cd /opt/irodori && \
    curl --fail --location --retry 3 -o package.tar.gz \
    https://github.com/nyosegawa/irodori-cpu/releases/download/v0.2.1/irodori-cpu-0.2.1-linux-x64.tar.gz && \
    echo "536ce2c9130ad984146b5cc87dc073e5e08a3a456c22694e6a162f185af539fd  package.tar.gz" | sha256sum -c - && \
    tar -xzf package.tar.gz --strip-components=1 && rm package.tar.gz
ENV XDG_CACHE_HOME=/opt/irodori-cache
COPY --chmod=755 Docker/voice-synthesizer/irodori-worker.sh /opt/irodori/worker
USER 1001:1001

# カタログの資材はchibi専用ステージだけで取得し、実行時の外部接続を不要にする。
FROM node:24.24.0-bookworm-slim AS chibi-assets
WORKDIR /opt/chibi
COPY Docker/voice-synthesizer/chibi/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY Docker/voice-synthesizer/chibi/prepare.mjs ./
RUN node prepare.mjs

FROM synthesis-base AS chibi
COPY --from=chibi-assets /usr/local/bin/node /usr/local/bin/node
COPY --from=chibi-assets /opt/chibi /opt/chibi
COPY Docker/voice-synthesizer/chibi/load.mjs Docker/voice-synthesizer/chibi/worker.mjs /opt/chibi/

# ターゲットを指定しない従来のビルドは追加のエンジンを含めない。
FROM synthesis-base AS voicevox
LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor
