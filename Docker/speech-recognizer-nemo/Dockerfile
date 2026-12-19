# syntax=docker/dockerfile:1
FROM nvidia/cuda:13.0.3-cudnn-runtime-ubuntu24.04 AS model-guard

# Composeからのモデル指定を依存導入前に検証する。
# 検証だけを独立ステージへ分離し、parakeet/nemo間でbuilderとrunnerのキャッシュを共有する。
ARG SINCRO_RECOGNIZER_MODEL=parakeet
RUN test "$SINCRO_RECOGNIZER_MODEL" = nemo || test "$SINCRO_RECOGNIZER_MODEL" = parakeet || \
    { echo "未対応のSINCRO_RECOGNIZER_MODELです。nemoまたはparakeetを指定してください。" >&2; exit 1; } && \
    touch /model-validated

FROM nvidia/cuda:13.0.3-cudnn-runtime-ubuntu24.04 AS kodama-assets

# cpu暫定モード用の固定ハッシュKodama資材をソース変更から独立して取得・検証する。
# 資材リスト（model_assets.py）が変わらない限りキャッシュを再利用し、通常ビルドの再取得を防ぐ。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update && \
    apt-get install --no-install-recommends -y ca-certificates python3
COPY ./sincromisor-server/speech-recognizer-cpu/src/speech_recognizer_cpu/model_assets.py /tmp/model_assets.py
RUN python3 /tmp/model_assets.py /opt/sincromisor/models/kodama

FROM nvidia/cuda:13.0.3-cudnn-runtime-ubuntu24.04 AS builder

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
    && apt-get install --no-install-recommends -y ca-certificates curl git \
    llvm-14-dev libsentencepiece-dev libprotobuf-dev python3-dev build-essential

USER ${SINCRO_USER_ID}
# ビルドツールの更新で依存導入が変わらないよう、公式バイナリの版を固定する。
COPY --from=ghcr.io/astral-sh/uv:0.13.5 --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    /uv /uvx ${SINCRO_USER_DIR}/.local/bin/

USER ${SINCRO_USER_ID}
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
# ソース変更で外部依存を再導入しないよう、ワークスペースの導入は後段へ分ける。
RUN --mount=type=cache,id=sincro-uv-nemo,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --no-install-workspace --group speech-recognizer-nemo

#------------------------------------------------------------
FROM nvidia/cuda:13.0.3-cudnn-runtime-ubuntu24.04 AS runner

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
ENV SINCRO_CONSUL_AGENT_HOST=sincro-consul-agent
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

COPY --link --from=kodama-assets --chown=1001:1001 \
    /opt/sincromisor/models/kodama \
    ${SINCRO_USER_DIR}/models/kodama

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
    ./sincromisor-server/speech-recognizer-nemo \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-nemo

USER ${SINCRO_USER_ID}
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/sincro-recognizer \
    ${SINCRO_USER_DIR}/sincromisor-server/sincro-recognizer
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/speech-recognizer-cpu \
    ${SINCRO_USER_DIR}/sincromisor-server/speech-recognizer-cpu
# cpu暫定モード用のKodamaライセンスを配置する。重みは固定版取得処理で検証して用意する。
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/assets/3rd_party/kodama \
    ${SINCRO_USER_DIR}/sincromisor-server/assets/3rd_party/kodama

# ソース配置後もロックを検証してワークスペースを導入する。
RUN --mount=type=cache,id=sincro-uv-nemo,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --group speech-recognizer-nemo

# 依存導入や.venv複製より後ろでモデル・推論設定を反映し、parakeet/nemo間でキャッシュを共有する。
RUN --mount=type=bind,from=model-guard,source=/model-validated,target=/run/model-validated \
    test -f /run/model-validated
ARG SINCRO_RECOGNIZER_MODEL=parakeet
ENV SINCRO_RECOGNIZER_MODEL=${SINCRO_RECOGNIZER_MODEL}
ENV SINCRO_RECOGNIZER_PRECISION=bf16
ENV SINCRO_RECOGNIZER_PARTIAL_MODE=throttled
ENV SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS=600
ENV SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS=300
ENV SINCRO_CPU_RECOGNIZER_MODEL_DIR=/opt/sincromisor/models/kodama
ENV PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True

WORKDIR ${SINCRO_USER_DIR}/sincromisor-server

# 起動時は対象グループを含む導入済み環境をそのまま使う。
# 認識サービスはモデルの永続キャッシュを優先して読み、欠損時だけ取得する。
CMD ["uv", "run", "--no-sync", "speech-recognizer-nemo/SpeechRecognizerNemoProcess.py"]
