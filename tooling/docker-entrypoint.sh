#!/bin/sh
set -eu

umask 077
alembic -c /app/apps/api/alembic.ini upgrade head
# 长任务可能在更新后才首次进入时间轴或导出。仅保留带内容哈希的公开模块。
(
    cd /app/dist/assets
    cache=/data/web-chunks
    mkdir -p "$cache"
    # 从版本退出使用时开始计时。镜像清单不包含容器上次启动时取回的文件。
    if [ -f "$cache/current" ]; then
        (cd "$cache" && xargs -0 -r touch -c -- < current)
    fi
    find "$cache" -maxdepth 1 -type f -mmin +1440 -delete
    xargs -0 -r cp -t "$cache" -- < /app/web-chunks
    cp /app/web-chunks "$cache/current"
    find "$cache" -maxdepth 1 -type f \( -name '*-????????.js' -o -name '*-????????.css' \) -exec cp -nt . -- {} +
)

exec "$@"
