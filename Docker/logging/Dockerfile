# 公式の固定版へHTTP死活確認用の静的BusyBoxだけを追加する。
FROM busybox:1.38.0-uclibc AS probe
FROM victoriametrics/victoria-logs:v1.53.0
COPY --from=probe /bin/busybox /busybox
