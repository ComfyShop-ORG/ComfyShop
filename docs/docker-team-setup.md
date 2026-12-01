# Docker Team 从零部署

用 PostgreSQL 和 RustFS 启动 Team 版，再分别启动 ComfyUI、官方和 RunningHub 三类工作机。官方目录初始化会创建维护账号，并把随镜像提供的工作流和封面导入为草稿。

本手册从空数据卷开始。准备好 Docker、Docker Compose v2.20.0 或更新版本、`curl`、`jq`、`openssl`、可访问的 ComfyUI 后端，以及 Atlas Cloud 和 RunningHub 的 API Key。已有实例按原配置与数据卷执行升级。 [部署与更新](deployment.md#更新)

## 1. 在项目根目录准备配置

进入仓库根目录后打开 `sh`，在同一个 Shell 里依次执行下面的命令。默认地址适用于 Docker Desktop 同机部署。`TEAM_ORIGIN` 是执行命令的主机用来访问 Team 的地址，`TEAM_WORKER_URL` 是工作机容器访问 Team 的地址。将 `COMFYUI_URL` 改为工作机容器实际可访问的 ComfyUI 地址。

在 Linux 或跨主机部署时，填写可达的内网地址或域名。官方工作机的 `QUOTE_BIND` 设置为 App 容器能访问的工作机宿主机接口，`TEAM_QUOTE_URL` 使用对应的地址和 `/quote` 路径。

```sh
set -eu
umask 077
test -f compose.team.yaml
docker compose version

TEAM_ORIGIN=http://127.0.0.1:9688
TEAM_WORKER_URL=http://host.docker.internal:9688
COMFYUI_URL=http://host.docker.internal:8188
TEAM_QUOTE_URL=http://host.docker.internal:8690/quote
QUOTE_BIND=127.0.0.1
OFFICIAL_OWNER=ComfyShop

PG_PASSWORD=$(openssl rand -hex 24)
RUSTFS_ACCESS_KEY=$(openssl rand -hex 10)
RUSTFS_SECRET_KEY=$(openssl rand -hex 20)
OFFICIAL_TOKEN=$(openssl rand -hex 32)
RUNNINGHUB_TOKEN=$(openssl rand -hex 32)
OFFICIAL_PASSWORD=$(openssl rand -hex 24)
CONNECTION_KEY=$(openssl rand -base64 32 | tr '/+' '_-')

read_secret() (
    terminal=$(stty -g)
    trap 'stty "$terminal"; printf "\n" >&2' 0
    trap 'exit 1' 1 2 15
    printf '%s ' "$1" >&2
    stty -echo
    IFS= read -r secret
    test -n "$secret"
    printf '%s\n' "$secret"
)

(
    set -C
    cat > .env.team <<EOF
COMPOSE_PROFILES=rustfs
COMFYSHOP_TEAM_BIND=0.0.0.0
COMFYSHOP_TEAM_PORT=9688
COMFYSHOP_POSTGRES_PASSWORD=$PG_PASSWORD
COMFYSHOP_STORAGE_BACKEND=s3
COMFYSHOP_S3_ENDPOINT_URL=http://rustfs:9000
COMFYSHOP_S3_BUCKET=comfyshop-media
COMFYSHOP_S3_REGION=us-east-1
COMFYSHOP_S3_ADDRESSING_STYLE=path
COMFYSHOP_S3_ACCESS_KEY_ID=$RUSTFS_ACCESS_KEY
COMFYSHOP_S3_SECRET_ACCESS_KEY=$RUSTFS_SECRET_KEY
COMFYSHOP_OFFICIAL_OWNER=$OFFICIAL_OWNER
COMFYSHOP_OFFICIAL_QUOTE_URL=$TEAM_QUOTE_URL
COMFYSHOP_WORKER_SERVICE_TOKENS__OFFICIAL=$OFFICIAL_TOKEN
COMFYSHOP_WORKER_SERVICE_TOKENS__RUNNINGHUB=$RUNNINGHUB_TOKEN
COMFYSHOP_CONNECTION_ENCRYPTION_KEY=$CONNECTION_KEY
EOF
)
```

本手册创建的 `.env.team` 和工作机 `.env` 都是私有文件，命令会在文件已存在时停止。后续启动使用原文件，尤其是 PostgreSQL 密码、RustFS 凭据和已有 RunningHub 连接的加密密钥。

## 2. 启动 PostgreSQL、RustFS 和 App

从项目根目录执行。Compose 会等待数据库和 RustFS 健康，运行一次 `rustfs-init` 创建 `comfyshop-media` 桶，再启动 App 并执行数据库迁移。

```sh
docker compose --env-file .env.team -f compose.team.yaml up -d --build --wait
docker compose --env-file .env.team -f compose.team.yaml ps --all
curl -fsS "$TEAM_ORIGIN/api/v1/health" | jq -e '.status == "ok"'
```

`db`、`rustfs`、`app` 应为 `healthy`，`rustfs-init` 应为 `Exited (0)`。Team 网页默认端口为 `9688`。

## 3. 启动官方工作机并导入官方目录

输入 Atlas Cloud API Key。官方工作机和一次性初始化服务从同一个目录启动。`official-init` 会在需要时注册维护账号，并将随镜像提供的条目导入到该账号的「我的 → 工作流」。等待命令输出「官方工作流同步完成」及工作流、封面数量。维护账号的初始密码保存在本目录 `.env` 的 `COMFYSHOP_OFFICIAL_OWNER_PASSWORD`。

```sh
ATLAS_KEY=$(read_secret 'Atlas Cloud API Key')
(
    cd integrations/official-worker
    set -C
    cat > .env <<EOF
COMFYSHOP_SERVER_URL=$TEAM_WORKER_URL
COMFYSHOP_WORKER_SERVICE_TOKENS__OFFICIAL=$OFFICIAL_TOKEN
ATLAS_CLOUD_API_KEY='$ATLAS_KEY'
COMFYSHOP_OFFICIAL_OWNER=$OFFICIAL_OWNER
COMFYSHOP_OFFICIAL_OWNER_PASSWORD=$OFFICIAL_PASSWORD
COMFYSHOP_OFFICIAL_WORKER_QUOTE_BIND=$QUOTE_BIND
COMFYSHOP_OFFICIAL_WORKER_QUOTE_PORT=8690
EOF
    docker compose --env-file .env -f compose.service.yaml up -d --build --wait official-worker
    docker compose --env-file .env -f compose.service.yaml run --rm -T official-init
)
unset ATLAS_KEY
```

`official-worker` 持续领取任务。`official-init` 成功后退出，导入的工作流保存在草稿里。

## 4. 登录并选择工作机所属空间

通过 API 登录上一步创建的维护账号。下面默认把 ComfyUI 工作机和 RunningHub 连接挂在该账号的个人空间。需要团队空间时，执行第二段命令创建团队，并在后续请求中沿用得到的 `workspace_team`。

```sh
TEAM_COOKIE=$(mktemp "${TMPDIR:-/tmp}/comfyshop-team-cookie.XXXXXXXX")
trap 'rm -f "$TEAM_COOKIE"' 0

TEAM_CSRF=$(
    printf '%s' "$OFFICIAL_PASSWORD" |
        jq -Rs --arg owner "$OFFICIAL_OWNER" '{username:$owner,password:.}' |
        curl -fsS -c "$TEAM_COOKIE" -H "Origin: $TEAM_ORIGIN" \
            -H 'Content-Type: application/json' --data-binary @- \
            "$TEAM_ORIGIN/api/v1/auth/login" |
        jq -er '.csrfToken | select(length > 0)'
)

team_post() {
    curl -fsS -b "$TEAM_COOKIE" -H "Origin: $TEAM_ORIGIN" \
        -H "X-CSRF-Token: $TEAM_CSRF" -H 'Content-Type: application/json' \
        --data-binary @- "$TEAM_ORIGIN/api/v1$1"
}

WORKSPACE_QUERY=''
```

```sh
# 需要把两条工作机连接放入新建团队空间时执行。
TEAM_ID=$(printf '%s' '{"name":"生成团队"}' | team_post /teams | jq -er '.id')
WORKSPACE_QUERY="?workspace_team=$TEAM_ID"
```

## 5. 注册并启动 ComfyUI 工作机

先向 Team 注册工作机取得 `apiKey`，再保存到 ComfyUI 工作机目录并启动。工作机第一次成功上报后会有运行版本和节点数量。

```sh
test ! -e integrations/comfyui/.env
MACHINE_NAME='ComfyUI Docker'
MACHINE_KEY=$(
    jq -nc --arg name "$MACHINE_NAME" '{name:$name}' |
        team_post "/machines$WORKSPACE_QUERY" | jq -er '.apiKey | select(length > 0)'
)
(
    cd integrations/comfyui
    set -C
    cat > .env <<EOF
COMFYSHOP_SERVER_URL=$TEAM_WORKER_URL
COMFYSHOP_API_KEY=$MACHINE_KEY
COMFYSHOP_COMFY_URL=$COMFYUI_URL
EOF
    docker compose --env-file .env -f compose.service.yaml up -d --build --wait comfyui-worker
)
unset MACHINE_KEY
```

## 6. 启动 RunningHub 工作机并添加连接

工作机目录保存服务令牌。RunningHub API Key 通过 Team API 写入所选空间的加密连接。中国站使用 `cn`，国际站使用 `ai`。

```sh
(
    cd integrations/runninghub-worker
    set -C
    cat > .env <<EOF
COMFYSHOP_SERVER_URL=$TEAM_WORKER_URL
COMFYSHOP_WORKER_SERVICE_TOKENS__RUNNINGHUB=$RUNNINGHUB_TOKEN
EOF
    docker compose --env-file .env -f compose.service.yaml up -d --build --wait runninghub-worker
)

RUNNINGHUB_SITE=cn
RUNNINGHUB_KEY=$(read_secret 'RunningHub API Key')
printf '%s' "$RUNNINGHUB_KEY" |
    jq -Rs --arg scope "$RUNNINGHUB_SITE" '{kind:"runninghub",name:"RunningHub",scope:$scope,apiKey:.}' |
    team_post "/machines/connections$WORKSPACE_QUERY" |
    jq -e '{name, worker}'
unset RUNNINGHUB_KEY
```

## 7. 确认全部生效

在项目根目录查看工作机状态。首次同步会经过一轮心跳，等待后执行下面的检查。ComfyUI 应显示在线、有节点、目录已同步，后端状态为 `idle` 或 `busy`。App 日志中，官方和 RunningHub 的领取接口各有 `200 OK`。

```sh
curl -fsS -b "$TEAM_COOKIE" "$TEAM_ORIGIN/api/v1/machines$WORKSPACE_QUERY" |
    jq -e --arg name "$MACHINE_NAME" '
        .items[] | select(.name == $name and .online and .nodeCount > 0 and .catalogSyncedAt)
        | select(.comfyStatus == "idle" or .comfyStatus == "busy")
        | {name, online, comfyStatus, nodeCount, runtime}'

APP_LOG=$(docker compose --env-file .env.team -f compose.team.yaml logs --no-color --tail=120 app)
for kind in official runninghub; do
    printf '%s\n' "$APP_LOG" | grep -E "POST /api/v1/worker/services/$kind/claim .* 200 OK" >/dev/null
    printf '%s 工作机接单鉴权正常\n' "$kind"
done
unset APP_LOG
```

在 Team 网络内检验官方报价的鉴权和连通性。第一条请求应收到 `401`。带令牌的请求使用探测适配器名，应收到 `404`，请求到此结束。

```sh
QUOTE_UNAUTHENTICATED=$(
    docker compose --env-file .env.team -f compose.team.yaml exec -T rustfs \
        curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST "$TEAM_QUOTE_URL"
)
test "$QUOTE_UNAUTHENTICATED" = 401

QUOTE_STATUS=$(
    printf 'Authorization: Bearer %s\n' "$OFFICIAL_TOKEN" |
        docker compose --env-file .env.team -f compose.team.yaml exec -T rustfs \
            curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -H @- \
            -F 'quote={"execution":{"adapter":"deployment-check"},"inputValues":{},"assets":[]}' \
            "$TEAM_QUOTE_URL"
)
test "$QUOTE_STATUS" = 404
printf '官方报价连接与鉴权正常\n'
```

`official-init` 的同步结果用于核对官方草稿和默认封面。ComfyUI 和 RunningHub 的工作机连接可在对应空间选用。再次启动某个服务时，从它的目录用原来的 `--env-file` 和 Compose 文件运行 `up -d --wait`。 [部署与排查](deployment.md)
