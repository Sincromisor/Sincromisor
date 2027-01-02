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

FROM nvidia/cuda:13.5.1-cudnn-runtime-ubuntu26.04 AS builder

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy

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
    && apt-get install --no-install-recommends -y ca-certificates curl \
    libsentencepiece-dev libprotobuf-dev python3-dev build-essential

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

# ロックの整合性を検証し、外部依存だけを導入する。
# ソース変更で外部依存を再導入しないよう、ワークスペースの導入は後段へ分ける。
RUN --mount=type=cache,id=sincro-uv-nemo,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --no-install-workspace --group speech-recognizer-nemo

#------------------------------------------------------------
FROM nvidia/cuda:13.5.1-cudnn-runtime-ubuntu26.04 AS runner

LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy
ENV SINCROMISOR_CONF=/opt/sincromisor/config.yml

ENV SINCRO_RECOGNIZER_HOST=0.0.0.0
ENV SINCRO_RECOGNIZER_PORT=8003
ENV SINCRO_RECOGNIZER_PUBLIC_BIND_HOST=speech-recognizer-nemo
ENV SINCRO_RECOGNIZER_PUBLIC_BIND_PORT=8003
ENV SINCRO_CONSUL_AGENT_HOST=consul-agent
ENV SINCRO_CONSUL_AGENT_PORT=8500

ENV SINCRO_S3_PUBLIC_BIND_HOST=
ENV SINCRO_S3_PUBLIC_BIND_PORT=
ENV SINCRO_S3_ACCESS_KEY=
ENV SINCRO_S3_SECRET_KEY=

# SINCRO_RECOGNIZER_VOICE_LOG_DIRが空の場合、音声認識ログを出力しない
ENV SINCRO_RECOGNIZER_VOICE_LOG_DIR=

# PyTorchのTriton演算は実行時にC拡張を生成するため、コンパイラーとPython開発用ヘッダーが必要。
# 基底イメージの自動削除を解除し、取得済みdebを排他キャッシュへ保持する。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update && \
    apt-get install --no-install-recommends -y \
    libsentencepiece0 libprotobuf-c1 ffmpeg opus-tools ca-certificates curl gcc libc6-dev python3-dev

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

COPY --link --from=tinyasr-assets --chown=1001:1001 \
    /opt/tinyasr \
    ${SINCRO_USER_DIR}/models/tinyasr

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
    ./sincromisor-server/speech-recognizer-nemo \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-nemo

USER ${SINCRO_USER_ID}
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-recognizer \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-recognizer
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-recognizer-cpu \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-cpu
# CPU暫定モード用のTinyASRとモデルのライセンスを配置する。
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/assets/3rd_party/tinyasr \
    ${SINCRO_USER_DIR}/sincromisor-server/assets/3rd_party/tinyasr

# ソース配置後もロックを検証してワークスペースを導入する。
RUN --mount=type=cache,id=sincro-uv-nemo,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --group speech-recognizer-nemo

# 依存導入や.venv複製より後ろで推論設定を反映し、設定変更時のレイヤー再構築を抑える。
ENV SINCRO_RECOGNIZER_PRECISION=bf16
ENV SINCRO_RECOGNIZER_PARTIAL_MODE=throttled
ENV SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS=600
ENV SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS=300
ENV SINCRO_CPU_RECOGNIZER_MODEL_DIR=/opt/sincromisor/models/tinyasr
ENV PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True

WORKDIR ${SINCRO_USER_DIR}/sincromisor-server

# 起動時は対象グループを含む導入済み環境をそのまま使う。
# 認識サービスはモデルの永続キャッシュを優先して読み、欠損時だけ取得する。
CMD ["uv", "run", "--no-sync", "speech-recognizer-nemo/SpeechRecognizerNemoProcess.py"]
