# syntax=docker/dockerfile:1
# Mecari常駐ワーカーバイナリをUbuntu 24.04 (glibc 2.39)向けにビルドし、
# ビルド依存（Clang 22 / libc++ 22 / Bazel 9）を実行イメージへ残さない。

FROM ubuntu:24.04 AS mecari-builder

ARG MECARI_REPO=https://github.com/google/mecari.git
ARG MECARI_COMMIT=5faf9a60aa70ca7433ed476d7a0a80c22f476b5a
ARG BAZELISK_VERSION=v1.31.0
ARG BAZELISK_SHA256=37c6c243a5a0d2cb6a16a74012c108c47ae9eb5c0455251881e66e7f393a4ce1
ARG BAZEL_VERSION=9.x

ENV DEBIAN_FRONTEND=noninteractive
ENV USE_BAZEL_VERSION=${BAZEL_VERSION}
ENV CC=clang-22
ENV CXX=clang++-22

RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update && \
    apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      gnupg \
      patch \
      python3 \
      unzip \
      zip && \
    curl -fsSL https://apt.llvm.org/llvm-snapshot.gpg.key | gpg --dearmor -o /usr/share/keyrings/llvm.gpg && \
    printf 'deb [signed-by=/usr/share/keyrings/llvm.gpg] https://apt.llvm.org/noble/ llvm-toolchain-noble-22 main\n' \
      > /etc/apt/sources.list.d/llvm-22.list && \
    apt-get update && \
    apt-get install -y --no-install-recommends \
      clang-22 \
      libc++-22-dev \
      libc++abi-22-dev \
      lld-22

RUN curl -fsSL -o /usr/local/bin/bazel \
      "https://github.com/bazelbuild/bazelisk/releases/download/${BAZELISK_VERSION}/bazelisk-linux-amd64" && \
    printf '%s  %s\n' "${BAZELISK_SHA256}" "/usr/local/bin/bazel" | sha256sum -c - && \
    chmod 0755 /usr/local/bin/bazel

WORKDIR /src/mecari

# 上流リポジトリの固定コミットだけを取得し、HEADが一致しなければビルドを止める。
RUN git init . && \
    git remote add origin "${MECARI_REPO}" && \
    git fetch --depth 1 origin "${MECARI_COMMIT}" && \
    git checkout --detach FETCH_HEAD && \
    test "$(git rev-parse HEAD)" = "${MECARI_COMMIT}"

# Sincromisor専用の常駐ワーカーソース群とBUILD定義をMecariツリーへ配置する。
COPY sincromisor-server/japanese-analyzer/native/mecari_worker/BUILD.bazel \
     sincromisor-server/japanese-analyzer/native/mecari_worker/*.h \
     sincromisor-server/japanese-analyzer/native/mecari_worker/*.cc \
     /src/mecari/sincromisor_worker/

# libc++/libc++abiを静的リンクし、実行環境にClangランタイム追加導入を不要にする。
RUN --mount=type=cache,id=sincro-mecari-bazel,target=/root/.cache/bazel \
    --mount=type=cache,id=sincro-mecari-bazelisk,target=/root/.cache/bazelisk \
    bazel build --config=opt \
      --repo_env=CC=clang-22 \
      --repo_env=CXX=clang++-22 \
      --cxxopt=-stdlib=libc++ \
      --host_cxxopt=-stdlib=libc++ \
      --linkopt=-stdlib=libc++ \
      --host_linkopt=-stdlib=libc++ \
      --linkopt=-fuse-ld=lld-22 \
      --host_linkopt=-fuse-ld=lld-22 \
      --linkopt=-Wl,-Bstatic \
      --linkopt=-lc++ \
      --linkopt=-lc++abi \
      --linkopt=-Wl,-Bdynamic \
      --host_linkopt=-lc++abi \
      //sincromisor_worker:mecari_worker && \
    mkdir -p /opt/out && \
    cp bazel-bin/sincromisor_worker/mecari_worker /opt/out/mecari_worker && \
    chmod 0755 /opt/out/mecari_worker && \
    ldd /opt/out/mecari_worker

FROM ubuntu:24.04 AS runtime

LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor

ARG SINCRO_USER_ID=sincromisor
ARG SINCRO_USER_DIR=/opt/${SINCRO_USER_ID}

ENV PATH=${SINCRO_USER_DIR}/.local/bin:${PATH}
ENV UV_LINK_MODE=copy
ENV SINCRO_ANALYZER_MODE=mecari
ENV SINCRO_ANALYZER_MECARI_WORKER=${SINCRO_USER_DIR}/mecari/mecari_worker
ENV SINCRO_ANALYZER_MECARI_MODEL=${SINCRO_USER_DIR}/mecari/mecari_prons_pitch.bin
WORKDIR ${SINCRO_USER_DIR}

RUN useradd -u 1001 -s /bin/bash -d ${SINCRO_USER_DIR} ${SINCRO_USER_ID} && \
    mkdir -p ${SINCRO_USER_DIR}/.cache/uv ${SINCRO_USER_DIR}/sincromisor-server ${SINCRO_USER_DIR}/mecari && \
    chown -R ${SINCRO_USER_ID}:${SINCRO_USER_ID} ${SINCRO_USER_DIR}

# curl: ComposeのHTTP死活確認
# 基底イメージの自動削除を解除し、取得済みdebを排他キャッシュへ保持する。
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get update \
    && apt-get install --no-install-recommends -y ca-certificates curl

USER ${SINCRO_USER_ID}
# ビルドツールの更新で依存導入が変わらないよう、公式バイナリの版を固定する。
COPY --from=ghcr.io/astral-sh/uv:0.13.15 --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    /uv /uvx ${SINCRO_USER_DIR}/.local/bin/

COPY --chown=1001:1001 pyproject.toml uv.lock .python-version README.md ./
# ロックに含まれる全メンバーの宣言を先に配置し、依存の導入層を再利用する。
COPY --parents --chown=1001:1001 sincromisor-server/*/pyproject.toml sincromisor-server/*/README.md ./

# ロックの整合性を検証し、外部依存だけを導入する。
# ソース未配置のワークスペースは後段で導入する。
RUN --mount=type=cache,id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv,uid=1001,gid=1001 \
    uv sync --locked --no-install-workspace --group japanese-analyzer

# ビルダーで静的リンクしたMecariワーカーとライセンス帰属資料をUID 1001所有で配置する。
COPY --link --from=mecari-builder --chown=1001:1001 \
    /opt/out/mecari_worker \
    ${SINCRO_USER_DIR}/mecari/mecari_worker
COPY --chown=${SINCRO_USER_ID}:${SINCRO_USER_ID} \
    ./sincromisor-server/assets/3rd_party/mecari \
    ${SINCRO_USER_DIR}/sincromisor-server/assets/3rd_party/mecari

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

# 固定版モデルをSHA-256検証付きで取得・展開し、実行時はオフライン検証のみで起動できるようにする。
RUN .venv/bin/python -m japanese_analyzer.mecari.assets ${SINCRO_USER_DIR}/mecari

WORKDIR ${SINCRO_USER_DIR}/sincromisor-server

# Uvicornに停止シグナルを直接届け、終了時のConsul登録解除を実行する。
CMD ["../.venv/bin/python", "japanese-analyzer/JapaneseAnalyzerProcess.py"]
