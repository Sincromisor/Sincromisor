# syntax=docker/dockerfile:1
FROM nvidia/cuda:13.5.1-cudnn-runtime-ubuntu26.04 AS builder

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy

WORKDIR ${SINCRO_USER_DIR}

RUN useradd -u 1001 -s /bin/bash -d ${SINCRO_USER_DIR} ${SINCRO_USER_ID} && \
    mkdir -p ${SINCRO_USER_DIR}/.cache/uv ${SINCRO_USER_DIR}/sincromisor-server && \
    chown -R ${SINCRO_USER_ID}:${SINCRO_USER_ID} ${SINCRO_USER_DIR}

# 基底イメージの自動削除を解除し、取得済みdebを排他キャッシュへ保持する。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update \
    && apt-get install --no-install-recommends -y ca-certificates build-essential python3-dev

USER ${SINCRO_USER_ID}
# ビルドツールの更新で依存導入が変わらないよう、公式バイナリの版を固定する。
COPY --from=ghcr.io/astral-sh/uv:0.13.15 --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    /uv /uvx ${SINCRO_USER_DIR}/.local/bin/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./pyproject.toml \
    ./uv.lock \
    ./.python-version \
    ${SINCRO_USER_DIR}/

# 文書だけの変更でGPU依存を再導入しないよう、依存宣言だけを先に配置する。
COPY --parents --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} sincromisor-server/*/pyproject.toml ${SINCRO_USER_DIR}/

ARG SINCRO_TRANSLATOR_UV_GROUP=speech-translator-cuda

# ロックの整合性を検証し、外部依存だけを導入する。
# ソース変更で外部依存を再導入しないよう、ワークスペースの導入は後段へ分ける。
RUN --mount=type=cache,id=sincro-uv-translator,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --no-install-workspace --group "${SINCRO_TRANSLATOR_UV_GROUP}"

#------------------------------------------------------------
FROM nvidia/cuda:13.5.1-cudnn-runtime-ubuntu26.04 AS runner

LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy
ENV PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
ENV SINCRO_TRANSLATOR_HOST=0.0.0.0
ENV SINCRO_TRANSLATOR_PORT=8009
ENV SINCRO_TRANSLATOR_PUBLIC_BIND_HOST=speech-translator
ENV SINCRO_TRANSLATOR_PUBLIC_BIND_PORT=8009
ENV SINCRO_TRANSLATOR_ENGINE=livoice
ENV SINCRO_TRANSLATOR_MODEL_DIR=/opt/sincromisor/models/translator
ENV SINCRO_TRANSLATOR_QUANTIZATION=bf16
ENV SINCRO_TRANSLATOR_BUSY_TIMEOUT=3.0
ENV SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS=300
ENV SINCRO_CONSUL_AGENT_HOST=consul-agent
ENV SINCRO_CONSUL_AGENT_PORT=8500

# PyTorchのTriton演算は実行時にC拡張を生成するため、コンパイラーとPython開発用ヘッダーが必要。
# 基底イメージの自動削除を解除し、取得済みdebを排他キャッシュへ保持する。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update && \
    apt-get install --no-install-recommends -y \
    curl ca-certificates libsndfile1 gcc libc6-dev python3-dev

RUN useradd -u 1001 -s /bin/bash -d ${SINCRO_USER_DIR} ${SINCRO_USER_ID} && \
    mkdir -p ${SINCRO_USER_DIR}/.cache/uv ${SINCRO_USER_DIR}/sincromisor-server && \
    chown -R ${SINCRO_USER_ID}:${SINCRO_USER_ID} ${SINCRO_USER_DIR}

WORKDIR ${SINCRO_USER_DIR}

# --link で前段のapt-getやENV変更から独立させ、巨大な.venv層の不要な再複製を防ぐ。
COPY --link --from=builder --chown=1001:1001 \
    ${SINCRO_USER_DIR}/.local \
    ${SINCRO_USER_DIR}/.local

COPY --link --from=builder --chown=1001:1001 \
    ${SINCRO_USER_DIR}/.venv \
    ${SINCRO_USER_DIR}/.venv

# COPY --link が親ディレクトリをroot所有で上書きするため、非再帰でホーム所有権だけ戻す。
RUN chown 1001:1001 ${SINCRO_USER_DIR}

COPY --from=builder --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ${SINCRO_USER_DIR}/pyproject.toml \
    ${SINCRO_USER_DIR}/uv.lock \
    ${SINCRO_USER_DIR}/.python-version \
    ${SINCRO_USER_DIR}/

# ワークスペースのパッケージ作成時に参照する説明文は実行段階で配置する。
COPY --parents --chown=1001:1001 README.md sincromisor-server/*/README.md ${SINCRO_USER_DIR}/

# 対象サービスと共通パッケージだけを配置し、他サービスの変更と依存同期を分離する。
# builderには全メンバーの依存宣言だけがある。実行段階でもロック検証に使う。
COPY --from=builder --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ${SINCRO_USER_DIR}/sincromisor-server \
    ${SINCRO_USER_DIR}/sincromisor-server
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-config \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-config
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-models \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-models
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-translator \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-translator

USER ${SINCRO_USER_ID}
ARG SINCRO_TRANSLATOR_UV_GROUP=speech-translator-cuda

# ソース配置後もロックを検証してワークスペースを導入する。
RUN --mount=type=cache,id=sincro-uv-translator,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --group "${SINCRO_TRANSLATOR_UV_GROUP}"

WORKDIR ${SINCRO_USER_DIR}/sincromisor-server

# モデル重みはホストから読み取り専用でマウントする。
CMD ["uv", "run", "--no-sync", "speech-translator/SpeechTranslatorProcess.py"]
