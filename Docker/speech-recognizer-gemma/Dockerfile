# syntax=docker/dockerfile:1
FROM ubuntu:24.04 AS runtime

LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy
ENV SINCROMISOR_CONF=/opt/sincromisor/config.yml

ENV SINCRO_RECOGNIZER_HOST=0.0.0.0
ENV SINCRO_RECOGNIZER_PORT=8003
ENV SINCRO_RECOGNIZER_PUBLIC_BIND_HOST=speech-recognizer-gemma
ENV SINCRO_RECOGNIZER_PUBLIC_BIND_PORT=8003
ENV SINCRO_CONSUL_AGENT_HOST=sincro-consul-agent
ENV SINCRO_CONSUL_AGENT_PORT=8500

WORKDIR ${SINCRO_USER_DIR}

RUN useradd -u 1001 -s /bin/bash -d ${SINCRO_USER_DIR} ${SINCRO_USER_ID} && \
    mkdir -p ${SINCRO_USER_DIR}/.cache/uv ${SINCRO_USER_DIR}/sincromisor-server && \
    chown -R ${SINCRO_USER_ID}:${SINCRO_USER_ID} ${SINCRO_USER_DIR}

# curl: ComposeのHTTP死活確認
# git: ロックに含まれるReazonSpeechの取得に必要
# 基底イメージの自動削除を解除し、取得済みdebを排他キャッシュへ保持する。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update \
    && apt-get install --no-install-recommends -y ca-certificates curl git opus-tools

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

# ロックの整合性を検証し、外部依存だけを導入する。
# ソース未配置のワークスペースは後段で導入する。
RUN --mount=type=cache,id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --no-install-workspace --group speech-recognizer-gemma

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
# CPU認識モデルのライセンスを配置する。重みは固定版取得処理で検証して用意する。
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/assets/3rd_party/kodama \
    ${SINCRO_USER_DIR}/sincromisor-server/assets/3rd_party/kodama

COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-recognizer-gemma \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-gemma

# ソース配置後もロックを検証してワークスペースを導入する。
RUN --mount=type=cache,id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --group speech-recognizer-gemma

WORKDIR ${SINCRO_USER_DIR}/sincromisor-server

# 固定ハッシュのモデルをビルド時に用意し、サービス起動はオフラインにする。
ENV SINCRO_CPU_RECOGNIZER_MODEL_DIR=/opt/sincromisor/models/kodama
RUN uv run --no-sync python -m speech_recognizer_cpu.model_assets /opt/sincromisor/models/kodama
EXPOSE 8003
CMD ["uv", "run", "--no-sync", "python", "-m", "speech_recognizer_gemma.process"]
