# 公式の固定版へHTTP死活確認用の静的BusyBoxだけを追加する。
FROM busybox:1.38.0-uclibc AS probe
FROM victoriametrics/victoria-logs:v1.56.0
LABEL org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor
COPY --from=probe /bin/busybox /busybox
