# syntax=docker/dockerfile:1
# Mecari常駐ワーカーバイナリをUbuntu 24.04 (glibc 2.39)向けに再現ビルドするビルダー定義。
# Gloop要件のClang 22 / libc++ 22とBazel 9をビルダー内に閉じ込め、単一バイナリだけを出力する。

FROM ubuntu:24.04 AS builder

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

# Sincromisor専用の常駐ワーカーソースとBUILD定義をMecariツリーへ配置する。
COPY BUILD.bazel mecari_worker_main.cc /src/mecari/sincromisor_worker/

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

FROM scratch AS export
COPY --from=builder /opt/out/mecari_worker /mecari_worker
