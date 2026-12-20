# syntax=docker/dockerfile:1
FROM nvidia/cuda:13.0.3-cudnn-runtime-ubuntu24.04 AS builder

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy

WORKDIR ${SINCRO_USER_DIR}

RUN useradd -u 1001 -s /bin/bash -d ${SINCRO_USER_DIR} ${SINCRO_USER_ID} && \
    mkdir -p ${SINCRO_USER_DIR}/.cache/uv ${SINCRO_USER_DIR}/sincromisor-server && \
    chown -R ${SINCRO_USER_ID}:${SINCRO_USER_ID} ${SINCRO_USER_DIR}

# git: ロックに含まれるReazonSpeechの取得に必要
# 基底イメージの自動削除を解除し、取得済みdebを排他キャッシュへ保持する。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update \
    && apt-get install --no-install-recommends -y ca-certificates git build-essential python3-dev

USER ${SINCRO_USER_ID}
# ビルドツールの更新で依存導入が変わらないよう、公式バイナリの版を固定する。
COPY --from=ghcr.io/astral-sh/uv:0.13.5 --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    /uv /uvx ${SINCRO_USER_DIR}/.local/bin/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./pyproject.toml \
    ./uv.lock \
    ./.python-version \
    ./README.md \
    ${SINCRO_USER_DIR}/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-config/pyproject.toml \
    ./sincromisor-server/sincro-config/README.md \
    ./sincromisor-server/sincro-config/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-config/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-models/pyproject.toml \
    ./sincromisor-server/sincro-models/README.md \
    ./sincromisor-server/sincro-models/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-models/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-extractor/pyproject.toml \
    ./sincromisor-server/speech-extractor/README.md \
    ./sincromisor-server/speech-extractor/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-extractor/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-recognizer-nemo/pyproject.toml \
    ./sincromisor-server/speech-recognizer-nemo/README.md \
    ./sincromisor-server/speech-recognizer-nemo/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-nemo/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/text-processor/pyproject.toml \
    ./sincromisor-server/text-processor/README.md \
    ./sincromisor-server/text-processor/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/text-processor/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/voice-synthesizer/pyproject.toml \
    ./sincromisor-server/voice-synthesizer/README.md \
    ./sincromisor-server/voice-synthesizer/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/voice-synthesizer/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-recognizer/pyproject.toml \
    ./sincromisor-server/sincro-recognizer/README.md \
    ./sincromisor-server/sincro-recognizer/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-recognizer/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-recognizer-cpu/pyproject.toml \
    ./sincromisor-server/speech-recognizer-cpu/README.md \
    ./sincromisor-server/speech-recognizer-cpu/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-cpu/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-recognizer-gemma/pyproject.toml \
    ./sincromisor-server/speech-recognizer-gemma/README.md \
    ./sincromisor-server/speech-recognizer-gemma/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-gemma/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/japanese-analyzer/pyproject.toml \
    ./sincromisor-server/japanese-analyzer/README.md \
    ./sincromisor-server/japanese-analyzer/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/japanese-analyzer/

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-translator/pyproject.toml \
    ./sincromisor-server/speech-translator/README.md \
    ./sincromisor-server/speech-translator/.python-version \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-translator/

ARG SINCRO_TRANSLATOR_UV_GROUP=speech-translator-cuda

# ロックの整合性を検証し、外部依存だけを導入する。
# ソース変更で外部依存を再導入しないよう、ワークスペースの導入は後段へ分ける。
RUN --mount=type=cache,id=sincro-uv-translator,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --no-install-workspace --group "${SINCRO_TRANSLATOR_UV_GROUP}"

#------------------------------------------------------------
FROM nvidia/cuda:13.0.3-cudnn-runtime-ubuntu24.04 AS runner

LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy
ENV SINCRO_TRANSLATOR_HOST=0.0.0.0
ENV SINCRO_TRANSLATOR_PORT=8009
ENV SINCRO_TRANSLATOR_PUBLIC_BIND_HOST=speech-translator
ENV SINCRO_TRANSLATOR_PUBLIC_BIND_PORT=8009
ENV SINCRO_TRANSLATOR_ENGINE=livoice
ENV SINCRO_TRANSLATOR_MODEL_DIR=/opt/sincromisor/models/translator
ENV SINCRO_TRANSLATOR_QUANTIZATION=bf16
ENV SINCRO_TRANSLATOR_BUSY_TIMEOUT=3.0
ENV SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS=300
ENV SINCRO_CONSUL_AGENT_HOST=consul-agent-translator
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
    ${SINCRO_USER_DIR}/README.md \
    ${SINCRO_USER_DIR}/pyproject.toml \
    ${SINCRO_USER_DIR}/uv.lock \
    ${SINCRO_USER_DIR}/.python-version \
    ${SINCRO_USER_DIR}/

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
