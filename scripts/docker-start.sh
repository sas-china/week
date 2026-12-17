#!/bin/sh
# 先拉起媒体转码服务（挂了自动重启），再以前台方式运行 nginx
(
  while true; do
    node /usr/local/bin/media-api.mjs
    echo "media-api 退出，2 秒后重启" >&2
    sleep 2
  done
) &
exec nginx -g 'daemon off;'
