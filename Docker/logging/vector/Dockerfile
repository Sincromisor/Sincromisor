# syntax=docker/dockerfile:1
# ホストのjournalctlに依存しないため、公式Debian版Vectorイメージをそのまま基底にする。
FROM timberio/vector:0.63.0-debian
LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor
ENTRYPOINT ["/usr/bin/vector"]
