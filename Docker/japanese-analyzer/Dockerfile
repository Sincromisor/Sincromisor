# syntax=docker/dockerfile:1
FROM ubuntu:24.04

LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy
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
    && apt-get install --no-install-recommends -y ca-certificates curl git

USER ${SINCRO_USER_ID}
# ビルドツールの更新で依存導入が変わらないよう、公式バイナリの版を固定する。
COPY --from=ghcr.io/astral-sh/uv:0.13.5 --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    /uv /uvx ${SINCRO_USER_DIR}/.local/bin/

COPY --chown=1001:1001 pyproject.toml uv.lock .python-version README.md ./
# ロックに含まれる全メンバー（speech-translatorを含む）の宣言を先に配置し、依存の導入層を再利用する。
COPY --parents --chown=1001:1001 sincromisor-server/*/pyproject.toml sincromisor-server/*/README.md sincromisor-server/*/.python-version ./

# ロックの整合性を検証し、外部依存だけを導入する。
# ソース未配置のワークスペースは後段で導入する。
RUN --mount=type=cache,id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --no-install-workspace --group japanese-analyzer

# 対象サービスと共通パッケージだけを配置し、他サービスの変更と依存同期を分離する。
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-config \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-config
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-models \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-models
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/japanese-analyzer \
    ${SINCRO_USER_DIR}/sincromisor-server/japanese-analyzer

# ソース配置後もロックを検証してワークスペースを導入する。
RUN --mount=type=cache,id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --group japanese-analyzer

WORKDIR ${SINCRO_USER_DIR}/sincromisor-server

# Uvicornに停止シグナルを直接届け、終了時のConsul登録解除を実行する。
CMD ["../.venv/bin/python", "japanese-analyzer/JapaneseAnalyzerProcess.py"]
