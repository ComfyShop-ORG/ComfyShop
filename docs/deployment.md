# Docker 部署

Web 和 API 使用同一个镜像，在容器内监听 `0.0.0.0:8688`。前端在构建阶段编译，运行时由 FastAPI 提供静态资源，使用同源 Cookie，无需额外 Nginx。

前端构建会为 JavaScript 文件生成比原件小的 `.js.br` 和 `.js.gz` 版本。自定义部署请保留完整的 `assets/` 目录。FastAPI 按浏览器声明的权重选择可用编码，同权重优先使用 Brotli。带构建哈希的脚本可缓存一年。打开 GLB 预览时，浏览器同时读取模型文件和渲染代码。Three.js 核心与 WebGL 渲染器各有独立的缓存地址。

Docker 启动时把当前版本带内容哈希的 JS、CSS 留在数据卷的 `web-chunks/` 下。旧页面可继续按需加载已退役的模块。退役满 24 小时后在下次启动时清理，新页面始终使用当前入口。自定义部署也应保留上一版静态资源以覆盖长时间打开的页面。验收时在更新前打开时间轴所在画布，更新后首次打开时间轴并导出，核对旧页面的模块请求与刷新后新入口均成功。

发布时保留完整的 `licenses/` 目录。Vite 按实际打包的前端依赖生成 `/licenses/THIRD-PARTY-NOTICES.txt`。升级依赖后，检查只有包名和许可类型的条目，从上游核对许可原文并更新 `apps/web/public/licenses/supplemental.txt`。MediaPipe 模型的声明单独保存在 `/licenses/mediapipe.txt`。

首次前端构建会校验并在缺少时下载浏览器推理模型。语音转写使用 [Whisper Tiny 的量化 ONNX 版本](https://huggingface.co/onnx-community/whisper-tiny)，口型分析使用 MediaPipe Face Landmarker。版本与 SHA-256 固定在 `apps/web/scripts/prepare-models.mjs`。部署时保留 `assistant-models/`、`assets/` 和 `licenses/`。单独托管静态文件时为推理 Worker 脚本设置 `Content-Security-Policy: connect-src 'self' data: blob:`，并按正确类型提供 JS 模块和 WASM。浏览器按实际请求加载相应文件。

## Compose 启动

一套部署以同一套路由提供简体中文、台湾繁体中文、英文、日文和韩文。反向代理将网页路径与 `/api/v1` 转发到同一服务。`COMFYSHOP_PUBLIC_URL` 填写平台的域名根地址，供邮件链接和工作机启动包使用。

基础版和团队版通过 [共用应用配置](../compose.app.yaml) 接收公开地址、Cookie、SMTP、语言及媒体限额等设置。`COMFYSHOP_MAX_ASSET_BYTES` 按字节设置单个输入素材上限，适用于工作流、资产库和封面，默认 256 MiB。`COMFYSHOP_MAX_ARTIFACT_BYTES` 设置平台接受的单个成品上限，默认 1 GiB。ComfyUI、RunningHub 和官方工作机从领取响应读取实际限额，Atlas 内联成品仍受解码上限约束。两项平台设置均可在对应部署的私有环境文件中设置。

`COMFYSHOP_ASSET_QUOTA_BYTES` 是个人空间及未单独配置的团队空间的素材上限，默认 10 GiB。实例维护者可以在私有环境文件用 `COMFYSHOP_TEAM_ASSET_QUOTA_BYTES` 为团队设定独立上限，JSON 对象的键为团队 ID，值为字节数，最小值为 1024。登录后可从 `/api/v1/teams` 读取自己加入的团队及其 ID。下方为两个示例团队分别设置 20 GiB 和 50 GiB。

```dotenv
COMFYSHOP_TEAM_ASSET_QUOTA_BYTES='{"11111111-1111-4111-8111-111111111111":21474836480,"22222222-2222-4222-8222-222222222222":53687091200}'
```

更新额度后，用相同 Compose 环境文件及项目参数执行 `docker compose up -d --no-build --wait app`。资产库显示生效额度。降低额度后保留已存素材，新增占用按调整后的上限校验。

语言优先使用浏览器记住的手动选择，其次为请求的 `Accept-Language`，最后为运行时 `COMFYSHOP_DEFAULT_LANGUAGE`。可选 `zh`、`zh-tw`、`en`、`ja`、`ko`，默认 `zh`。示例 `COMFYSHOP_DEFAULT_LANGUAGE=en` 设英文为回退语言。

`COMFYSHOP_MENU_LANGUAGES` 设置页头语言菜单。示例 `COMFYSHOP_MENU_LANGUAGES=zh,en` 按顺序显示简体中文和英文，省略时显示所有注册语言。配置至少两项时，宽屏显示语言按钮，手机在「显示与语言」菜单中列出语言。配置只影响菜单，所有注册语言仍参与匹配。修改这两项语言设置后，沿用原 Compose 参数执行 `docker compose up -d --no-build --wait app`。

在项目根目录用 `compose.yaml` 启动基础版 App，默认使用 SQLite 和本地存储。需要调整 App 配置时，将 `.env.example` 复制为 Git 忽略的 `.env.sqlite`，并在命令中加上 `--env-file .env.sqlite`。Team 使用根目录的 `compose.team.yaml` 和 `.env.team`。

```sh
docker compose -f compose.yaml up -d --build --wait
```

在本机访问 `http://localhost:8688`，其他设备使用服务器实际地址。容器入口执行 Alembic 迁移，API 启动时安装图片编辑所用的 Qwen 工作流。

### 图片编辑

图片编辑器支持在浏览器中裁剪、添加图层和导出图片。使用 AI 功能时，个人与团队空间共用内置工作流版本，各自使用当前空间的素材、工作机和任务权限。这两个版本不出现在公共目录。

| AI 功能  | 用法                                                                                   |
| -------- | -------------------------------------------------------------------------------------- |
| 局部重绘 | 在图上涂出修改区域，或上传与原图同尺寸的黑白遮罩。白色区域接受重绘，黑色区域保留原图。 |
| 智能扩图 | 选择比例或拖动选框和原图，按需在高级参数中调整四边距离。至少扩展一边。                 |

这两项需要支持 `TextEncodeQwenImage21` 和 `QwenImage21Cache` 的 ComfyUI，以及默认模型 `diffusion_models/qwen_image_2.1_int8_convrot.safetensors`、`text_encoders/qwen3vl_8b_int8_convrot.safetensors` 和 `vae/qwen_image_2.1_vae_bf16.safetensors`。这些路径相对于工作机的 ComfyUI 模型目录。

局部重绘第 2 版使用 `ImageScaleToTotalPixels` 将原图对齐到参考图的采样尺寸，通过 `VAEEncode` 和 `SetLatentNoiseMask` 在选区内采样，最后由 `ImageCompositeMasked` 按原尺寸合成，保留选区外像素。已提交的任务保留原工作流版本。

扩图还需 `loras/qwen-image-2.1-outpaint-v2.safetensors`。默认左右各扩 128 像素，上下为 0。模型读取带灰边的整张画布，按约 100 万像素采样 25 步，再还原到用户设置的尺寸。接缝向原图内最多羽化 32 像素，保留其余原图像素。[扩图 LoRA 与参考工作流](https://huggingface.co/ausboss/Qwen-Image-2.1-Outpaint-LoRA)

### 容器配置

默认配置如下：

- Compose 项目名为 `comfyshop`，服务名为 `app`。
- 宿主机和容器内端口均为 `8688`，对所有 IPv4 网卡开放。
- `comfyshop-data` 数据卷挂载到 `/data`，保存 SQLite 数据库、原件和派生缓存。新上传的原件写入 `originals/`。
- 容器以 UID/GID `10001` 运行，自动执行迁移，配置 `unless-stopped` 重启策略。
- 健康检查请求 `/api/v1/health`。镜像包含 `ffmpeg` 和 `ffprobe`，用于检查视频采集结果并生成封面与短片。

查看状态、日志或停止服务：

```sh
docker compose ps
docker compose logs -f app
docker compose down
```

正常启动、重启和 `down` 均保留数据卷。使用宿主机目录替代数据卷时，该目录需要允许 UID/GID `10001` 读写。

如果 PostgreSQL 在局域网另一台服务器上，把 `COMFYSHOP_DATABASE_URL` 写入仓库外的私有环境文件，用 `docker compose --env-file "$COMFYSHOP_ENV_FILE" up -d --build --wait` 启动基础版。示例中的 `COMFYSHOP_ENV_FILE` 是调用命令的 Shell 变量，使用前将它设为该私有文件的绝对路径。[环境示例](../.env.example) 中的 `db.lan.example` 需换成应用容器可访问的数据库局域网 IP 或主机名。应用卷保存媒体，业务数据写入指定的 PostgreSQL。已有 SQLite 数据迁入新库的步骤见下方的备份迁移说明。

## 工作机连接 App

先启动 App，再进入对应工作机目录，从 `.env.example` 创建本目录的私有 `.env`。在 `COMFYSHOP_SERVER_URL` 填工作机容器可访问的 App HTTP(S) 根地址，工作机会自动拼接 API 路径。Docker Desktop 同机部署可填 `http://host.docker.internal:8688`，Team 的默认端口为 `9688`。通过局域网连接时可填 App 宿主机的内网地址或域名。App 设置了 `COMFYSHOP_ALLOWED_HOSTS` 时，将该地址的主机名加入允许列表。

同机运行多个同类工作机时，使用各自的 env 文件和不同的 Compose 项目名，可以在 env 中用 `COMPOSE_PROJECT_NAME` 指定。ComfyUI 实例各用一个状态卷，官方工作机各用一个报价发布端口。升级已有的独立工作机时，用原项目名更新对应服务，例如 `comfyshop-team-comfyui`。

## ComfyUI 工作机

[ComfyUI 工作机](../integrations/comfyui/compose.service.yaml)使用 `.env` 中的地址连接 App 和已有的 ComfyUI 后端。GPU 计算由 ComfyUI 执行。

调用 `POST /api/v1/auth/register` 注册账号，已有账号使用 `POST /api/v1/auth/login` 登录。`Origin` 使用该部署的访问地址。保留会话 Cookie 和响应中的 `csrfToken`，调用 `POST /api/v1/machines` 时在请求头 `X-CSRF-Token` 传入令牌，请求体用 `name` 指定工作机名称。已有工作机可通过 `POST /api/v1/machines/{machine_id}/rotate` 换发密钥。

从 [ComfyUI 环境示例](../integrations/comfyui/.env.example) 创建工作机目录的 `.env`。将 API 返回的 `apiKey` 填入 `COMFYSHOP_API_KEY`，将容器可访问的 ComfyUI 地址填入 `COMFYSHOP_COMFY_URL`。

```sh
cd integrations/comfyui
docker compose --env-file .env -f compose.service.yaml up -d --build --wait
```

接入后在「工作机」页核对心跳、ComfyUI 状态和节点同步时间。

执行恢复记录写入当前 Compose 项目的 `comfyui-worker-state` 卷。默认项目名为 `comfyshop-comfyui`，生成的卷名为 `comfyshop-comfyui_comfyui-worker-state`。用同一个 Compose 项目重启或重建容器即可读取这个卷中的记录。

## 官方工作机

官方工作机使用[自己的 Compose 文件](../integrations/official-worker/compose.service.yaml)。从 [官方工作机环境示例](../integrations/official-worker/.env.example) 创建该目录的 `.env`。

在 App 和官方工作机各自的 env 中设置相同的 `COMFYSHOP_WORKER_SERVICE_TOKENS__OFFICIAL`。令牌至少 32 字符，可用 `openssl rand -hex 32` 生成。`COMFYSHOP_OFFICIAL_OWNER` 留空时使用 `ComfyShop`。首次运行 `official-init` 创建维护账号时，在工作机的 env 中设置 `COMFYSHOP_OFFICIAL_OWNER_PASSWORD`（8–128 位）。使用已有账号时，将两端的 `COMFYSHOP_OFFICIAL_OWNER` 设为该账号的完整用户名，大小写也需一致。

在官方工作机的 `.env` 中填写 `COMFYSHOP_SERVER_URL` 和 `ATLAS_CLOUD_API_KEY`。生成费用计入该密钥对应的账号。

启用报价时，在 App 的 `.env.sqlite` 或 `.env.team` 中设置 `COMFYSHOP_OFFICIAL_QUOTE_URL`，填 App 容器可访问的工作机 `/quote` 地址。Docker Desktop 同机部署可用 `http://host.docker.internal:8690/quote`。App 使用同一个官方工作机服务令牌鉴权，报价地址留空时隐藏报价入口。

工作机默认在宿主机的 `127.0.0.1:8690` 发布报价。通过内网访问时，在官方工作机的 `.env` 中用 `COMFYSHOP_OFFICIAL_WORKER_QUOTE_BIND` 指定相应的宿主机地址，用 `COMFYSHOP_OFFICIAL_WORKER_QUOTE_PORT` 调整发布端口，并在 App 的报价 URL 中填写对应地址和端口。

```sh
cd integrations/official-worker
docker compose --env-file .env -f compose.service.yaml up -d --build --wait
docker compose --env-file .env -f compose.service.yaml run --rm -T official-init
```

`official-worker` 持续领取任务。需要同步官方目录时运行 `official-init`，将内置条目导入维护账号的「我的工作流」作为草稿，同时同步匹配的默认封面。维护账号试跑验收后即可发布。同步结果写入命令输出，`--rm` 会在执行结束后移除初始化容器。

每个官方工作机实例默认最多同时执行 4 次生成。同一任务内的多次生成和其他任务共用这些名额。例如，一个任务正在生成 3 次，另一个任务可以同时生成 1 次。每次生成从准备素材到成品回传占用一个名额，结束后立即释放。成品按原执行序号保存。可在私有部署环境文件中设置 `COMFYSHOP_OFFICIAL_WORKER_MAX_CONCURRENCY` 为正整数，再用上方的 `up` 命令应用配置。直接运行时可用 `comfyshop-official-worker run --max-concurrency 8` 覆盖环境配置，8 为示例值。

内置工作流按 API 供应商和模型保存为 `workflows/<供应商>/<模型路径>/workflow.json`。Atlas Cloud 的模型路径沿用 `execution.config.model`，例如 `workflows/atlas-cloud/bytedance/seedance-2.5-flash/text-to-video/workflow.json`。清单中每个 `key` 对应一份执行定义，`translations` 保存五种语言的名称、简介、标签、选项文案和参数帮助。维护账号可在「我的工作流」上传同一份完整清单。[内置工作流目录](../integrations/official-worker/comfyshop_official_worker/workflows/)

部署时使用同一构建版本的 API 和官方工作机。

`COMFYSHOP_OFFICIAL_OWNER` 配置的维护账号可在「我的 → 工作流 → 导入工作流 → 官方服务清单 JSON → 管理导入权限」按账号名授权或撤销。接收授权的账号可导入清单并更新自己名下的条目。已属于其他作者的全局标识会返回冲突。导入的草稿由导入人试跑、编辑和发布。撤销会阻止后续导入和清单更新，已有工作流继续由原作者管理。

作者重新导入自己的清单时沿用原工作流 ID。只更新译文时复用原执行版本、实际默认值和表单哈希。作者自行编辑的标题、简介和参数说明保留原文。

官方工作机镜像随内置 Atlas Cloud 工作流提供宽 320 像素、高度按原图比例缩放的 WebP 封面。`official-init` 按 `official_key` 同步默认封面，相同图片复用已登记的媒体。自定义模型目录可选放置 `cover.webp` 或 `cover.png`，两者同时存在时优先使用 WebP。重复同步保留作者上传的封面和指定的作品。

新增兼容 Atlas 协议的模型可直接上传清单。也可在仓库根目录用 `uv run --project integrations/official-worker --locked comfyshop-official-worker sync /path/to/model.json` 上传自定义文件，使用私有环境变量指定 `COMFYSHOP_SERVER_URL` 与服务凭据。运行中的官方工作机从领取结果读取冻结的模型配置。

## RunningHub 工作机

RunningHub 使用[自己的 Compose 和 env](../integrations/runninghub-worker/README.md#部署)。根据部署说明给 App 设置连接加密密钥，并在 App 与工作机使用相同的 RunningHub 服务令牌。

## 工作机日志

ComfyUI、官方和 RunningHub 工作机使用 Loguru。容器将日志写入 stderr，每条记录包含带时区的时间、级别、消息和工作机类型 `worker_kind`。领取任务后可按 `task_id` 查找记录，多次执行用 `execution_index` 区分。官方目录同步命令的 stdout 逐行输出结果 JSON。

`COMFYSHOP_WORKER_LOG_LEVEL` 默认 `INFO`，可设为 `DEBUG`、`INFO`、`WARNING`、`ERROR` 或 `CRITICAL`。`INFO` 记录任务领取和执行结果。排查续租、网络重试或逐件回传时，可在该工作机的 env 中设置 `COMFYSHOP_WORKER_LOG_LEVEL=DEBUG`，重新运行其 `up` 命令。查看日志时沿用该命令的 `--env-file` 和 `-f`，将 `up` 及其参数改为 `logs -f`。官方工作机的 Atlas 请求还可按 `prediction_id` 跟踪。

## 团队版 Compose

团队版 Compose 示例启动 PostgreSQL 17、RustFS 和 App。媒体原文件默认写入 RustFS 的 `comfyshop-media` 桶。项目和数据卷与基础版各自独立。数据库和 RustFS 端口只在 Compose 网络内可用。团队版需要 Docker Compose v2.20.0 或更新版本。 [Compose 配置](../compose.team.yaml) · [环境变量示例](../.env.team.example)

团队版默认将 Web 和 API 发布到宿主机的 `0.0.0.0:9688`。在宿主机访问 `http://localhost:9688`，其他设备使用服务器的实际 IP 或域名及端口 `9688`。可用 `COMFYSHOP_TEAM_BIND` 和 `COMFYSHOP_TEAM_PORT` 调整宿主机入口。仅通过宿主机上的反向代理提供服务时可设 `COMFYSHOP_TEAM_BIND=127.0.0.1`。

首次试用时，可以在项目根目录用示例配置和新数据卷直接启动。示例中的 `COMPOSE_PROFILES=rustfs` 会启用 RustFS，Compose 会在启动 App 前初始化媒体桶。

```sh
docker compose --env-file .env.team.example -f compose.team.yaml up -d --build --wait
```

长期部署时，在首次创建数据卷前把示例复制为项目根目录的私有 `.env.team`，设置独立的 PostgreSQL 和 RustFS 凭据。可用 `openssl rand -hex 24` 生成 URL 安全的 PostgreSQL 密码。已有数据卷使用原配置与凭据。

```sh
TEAM_ENV=.env.team
chmod 600 "$TEAM_ENV"

team() {
  docker compose --env-file "$TEAM_ENV" -f compose.team.yaml "$@"
}

team up -d --build --wait
```

从使用原始像素宽高的版本升级时，应用会分批核对非正方形的 JPEG、PNG、WebP 和 AVIF 原件。使用对象存储时会读取这些文件，产生相应的下载流量。核对只更新数据库中的尺寸和检查标记。

已有部署若显式设置了 `COMFYSHOP_TEAM_BIND=127.0.0.1`，可改为 `0.0.0.0` 并执行 `team up -d --no-deps --no-build --wait app`，让其他设备可以访问。

首次部署时也可在 `.env.team` 中选择其他存储方式。

- **应用卷**。将 `COMPOSE_PROFILES` 留空，并设置 `COMFYSHOP_STORAGE_BACKEND=local`。原文件写入应用数据卷。
- **外部 S3**。将 `COMPOSE_PROFILES` 留空，使用 `COMFYSHOP_STORAGE_BACKEND=s3`，并填写端点、区域、寻址模式、桶名和凭据。提前创建私有专用桶，初始化服务会检查应用凭据能访问该桶。AWS S3 可省略端点。凭据也可由 SDK 凭据链提供。

S3 账号需要列出桶和读、写、删 `originals/`、`derived/` 下的对象。兼容端点需支持条件 PUT、单段 Range GET 和批量删除对象。原件由 API 鉴权并流式返回，视频拖动使用 `206 Partial Content`。S3 的多段 Range 请求返回完整原件。S3 模式在桶中保存派生文件，应用卷保存本地缓存。应用卷缓存清理后会先尝试读取 S3，缺失时用原件再生成。

基础版也可使用外部 S3。在启动应用之前创建私有专用桶，并在基础版的私有环境文件里使用相同的 `COMFYSHOP_STORAGE_BACKEND` 和 `COMFYSHOP_S3_*` 配置。

开启桶版本控制后，回收原件会写入删除标记，非当前版本继续占用存储。按团队的备份保留期限，为 `originals/` 设置非当前版本到期和过期删除标记清理规则。对 `derived/` 可单独设置较短的非当前版本保留期。应用的派生缓存容量按当前版本计算。

直接运行 API 或使用独立镜像时，可通过 `COMFYSHOP_DATABASE_URL=postgresql+psycopg://…` 接入已有 PostgreSQL。原文件存储的环境变量与团队版相同，数据库与存储可分别选择。

SQLite 和 PostgreSQL 共用 Alembic 基线 `32d7a531d8bf`。空库从该基线建表，已在该修订的数据库可直接升级。若数据库仍在更早的修订，先用包含对应迁移链的版本升级至此基线。直接改写修订号会跳过必要的数据转换。

### 从 SQLite 备份迁入团队版

备份和目标 PostgreSQL 都须使用当前 Alembic 修订。目标库可以为空，也可以只含系统提示词、系统作者和内置工作流，包括旧版遗留的系统裁剪、图层工作流及其版本。含有用户数据的目标库会拒绝导入。归档根目录包含 `comfyshop.db`，有原件时同时包含 `originals/`。先在源实例等待活动任务结束并停止应用。以下示例在仓库外写入备份和校验文件。

```sh
BACKUP_DIR=/absolute/private/comfyshop-backup
install -d -m 700 "$BACKUP_DIR"
umask 077
docker compose stop app
docker compose run --rm --no-deps -T --entrypoint tar app --hard-dereference -C /data -cf - . > "$BACKUP_DIR/data.tar"
(cd "$BACKUP_DIR" && shasum -a 256 data.tar > SHA256SUMS)
```

使用全新的目标数据库和空的原文件存储。以下是 RustFS 示例。若目标使用本地存储或外部 S3，预备好存储后只启动 `db`，其余命令去掉 `--profile rustfs`。

```sh
(cd "$BACKUP_DIR" && shasum -a 256 -c SHA256SUMS)
team --profile rustfs build app
team --profile rustfs up -d --wait db rustfs
team --profile rustfs run --rm -T rustfs-init
team --profile rustfs run --rm --no-deps -T app python -m comfyshop_api.restore_data - < "$BACKUP_DIR/data.tar"
team --profile rustfs up -d --wait
```

导入会核对源和目标的数据库修订、引用、原件大小和 SHA-256，再以事务写入 PostgreSQL，保留账号、工作流版本、任务、执行、作品、工作机记录及媒体 ID。恢复后用原账号重新登录，重新申请重置密码和邮箱确认链接。缩略图、视频封面和短片会按需生成。若最终提交的回执丢失，恢复工具重连 PostgreSQL 核对事务结果。若数据库暂时无法连接，待连接恢复后核对账号和媒体记录。导入中断且目标库为空时，可用同一份备份重试。工具校验目标中已有原件的键、大小和 SHA-256，再补齐缺失文件。

### 团队版备份与容器重建

备份时等待活动任务结束，停止应用后从同一时间点备份数据库和原文件。

```sh
team --profile rustfs stop app
team exec -T db pg_dump -U comfyshop -Fc comfyshop > "$BACKUP_DIR/database.dump"
```

本地存储模式用上节的 `tar` 命令归档应用卷，将命令开头的 `docker compose` 换成 `team`。S3 模式同步备份专用桶，保留对象键及 Content-Type。可使用服务提供的私有桶备份，或者在自管 RustFS 停机后归档其数据卷。恢复团队版时先准备同一份备份的原文件和空 PostgreSQL 数据库，再执行 `team exec -T db pg_restore -U comfyshop -d comfyshop --exit-on-error --single-transaction --no-owner --no-privileges < "$BACKUP_DIR/database.dump"`，最后启动应用。

重建时保留项目名、环境文件和数据卷。以 RustFS 为例运行 `team --profile rustfs up -d --force-recreate --wait`。查看 `team --profile rustfs ps`，请求 `/api/v1/health`，再核对原账号、任务和公开作品能读取。用原账号打开私有素材，确认其他账号和访客无法读取。选择可播放的视频在浏览器拖动进度，网络面板中的原视频 API 应返回 `206` 和 `Content-Range`。撤回公开后再用访客请求原文件，应返回 `404`。

## 端口与配置

平台支持的环境变量、默认值和允许范围见 [`.env.example`](../.env.example)。工作机从自己的启动环境读取设置，取值见 [工作机配置](../integrations/comfyui/README.md#工作机配置)。

基础版默认将 Web 和 API 发布到宿主机的 `0.0.0.0:8688`。在环境文件中用 `COMFYSHOP_BIND` 设置监听地址，用 `COMFYSHOP_PORT` 设置宿主机端口。容器内使用 `8688`。

```sh
COMFYSHOP_BIND=127.0.0.1 COMFYSHOP_PORT=9688 docker compose up -d --build --wait
```

API 配置通过 Compose 的 `environment` 注入。将自定义配置保存在仓库外的覆盖文件，例如 `/absolute/private/compose.settings.yaml`：

```yaml
services:
  app:
    environment:
      COMFYSHOP_ALLOWED_HOSTS: '["127.0.0.1","comfyshop.example"]'
```

再使用两个配置文件启动：

```sh
docker compose -f compose.yaml -f /absolute/private/compose.settings.yaml up -d --build --wait
```

将示例域名换成实际域名或 IP，保留 `127.0.0.1` 供健康检查使用。容器默认配置 `COMFYSHOP_DATA_DIR=/data`、`COMFYSHOP_STATIC_DIR=/app/dist`；通过 HTTPS 入口访问时可设置 `COMFYSHOP_COOKIE_SECURE=true`。Compose 的 `--env-file` 用于变量替换，不会自动将所有变量传入应用。

部署在反向代理（例如负责 HTTPS 的 Nginx）之后时：

- 设置 `COMFYSHOP_PUBLIC_URL` 为用户访问的地址，例如 `https://comfyshop.example`。工作机启动包里的 `serverUrl` 和分享预览图使用此地址；未设置时取请求的地址，经代理转发后可能变成 `http://` 或内网地址。
- 设置 uvicorn 读取的 `FORWARDED_ALLOW_IPS` 为代理的地址，即容器看到的代理来源地址，例如 `172.18.0.1`（示例，以实际网络为准）。登录、找回密码和工作机接入申请按来源地址限制频率，不设置时所有访问者共用代理的地址，容易一起被限制。只填写实际的代理地址，不要使用 `*`。代理必须用真实来源覆盖（或追加到末尾）`X-Forwarded-For`，不能原样转发客户端自带的值，例如 Nginx 的 `proxy_set_header X-Forwarded-For $remote_addr;`。
- 代理运行在宿主机时，用 `COMFYSHOP_BIND=127.0.0.1` 将基础版入口限制为本机访问。团队版使用 `COMFYSHOP_TEAM_BIND=127.0.0.1`。

若用 Caddy 管理 HTTPS，把 Caddy 的 `/data` 挂载到持久卷。重建容器时继续使用同一卷，以保留证书和 ACME 账号。用浏览器或 `openssl s_client` 查看实际证书的到期时间，并用 Caddy 日志检查续期。平台部署与续期分别验证，续期后再次检查公网入口实际送出的证书。

设置 `COMFYSHOP_SMTP_HOST` 及相关变量可发送邮箱确认和密码重置邮件。发送邮件时必须用 `COMFYSHOP_PUBLIC_URL` 配置可信的平台地址。未设置邮件服务时，链接写入受限的服务日志，可用 `docker compose logs app` 查阅。此时若同时省略平台地址，日志会给出站内路径，按实际使用的平台地址打开。

两种 Compose 部署均从私有环境文件读取 [环境变量示例](../.env.example) 中的应用运行参数，包括会话和工作机租约时长、素材和部分成品保留期、执行成品数量上限及邮件链接有效期。修改后重新创建 `app` 容器。自定义 `COMFYSHOP_FFMPEG` 和 `COMFYSHOP_FFPROBE` 时填写容器内的命令名或路径。

`COMFYSHOP_FAILED_ARTIFACT_TTL_SECONDS` 设置部分成品从执行失败或取消到允许回收的保留时长，单位为秒，默认 `86400`，最小 `60`。

工作机独立运行。跨机器部署时，用工作机能访问的平台地址打开网页并下载启动包，或配置 `COMFYSHOP_PUBLIC_URL` 指定包内地址。启动前核对 `worker.json` 中的 `serverUrl`。平台与工作机同机运行时，可用 `http://localhost:8688`。首次启动后在浏览器里确认接入，无桌面环境时可使用终端显示的地址或二维码。也可手动添加工作机并下载包含 API Key 的配置。清空平台后需要重新创建账号、工作机及密钥。GPU 计算与 ComfyUI 依赖由工作机承担。参见 [工作机接入](../integrations/comfyui/README.md)。

### 发布工作机更新

修改 `integrations/comfyui/pyproject.toml` 中的工作机版本，更新 `uv.lock` 后构建。每个正式版本对应一份固定的发布包。签名私钥存放在发布环境，平台数据目录接收发布包、签名清单和公钥。以下为通用示例，输出目录对应平台数据目录下的 `worker-releases`，容器内默认为 `/data/worker-releases`。

```bash
# 第一次发布时生成私钥。以下路径均为示例。
openssl genpkey -algorithm Ed25519 -out /secure/comfyshop-worker-signing.pem
pnpm build
uv run --package comfyshop-worker python tooling/publish-worker-release.py \
  --key /secure/comfyshop-worker-signing.pem /srv/comfyshop-data/worker-releases
```

发布命令先写入签名 ZIP，再原子替换 `release.json`，随后清理平台发布目录中的旧版 ZIP。工作机交付当前任务后获取最新版。如果下载时恰逢发布切换，平台会重新安排这次更新。部署时先升级平台，再用此流程发布和清理旧包。

若构建机和平台分开，先签名到发布环境的暂存目录。将 `release.json` 和摘要命名的 ZIP 一起传到平台侧的暂存目录。运行以下命令，把验证、切换和旧包清理作为一次发布执行。以下路径均为示例。

```bash
uv run --package comfyshop-worker python tooling/publish-worker-release.py \
  --install-from /absolute/staging/worker-release /srv/comfyshop-data/worker-releases
```

首次从可信渠道安装带公钥的工作机启动包。后续在工作机页选择「更新到最新版」。签名保护更新包内容，使用 HTTPS 可保护平台与工作机的连接和控制请求。

## 更新与清空

### 更新

使用当前 Alembic 基线的平台可按以下步骤更新。让活动任务完成，停止共用数据库或数据卷的所有应用实例，备份同一时间点的数据库和 `originals/` 下的原件。随后重新构建镜像并启动平台。

```sh
docker compose up -d --build --wait
```

平台和网页使用同一镜像，启动时应用数据库迁移。修订 `31cd90f679e5` 补齐画布视角和缺失的结果快照。已有结果保留原来的布局，手动展开时沿用升级时的输入连线。

平台和各类工作机统一使用协议 6。升级前等待正在运行的任务结束，再一同更新。独立安装的 ComfyUI 工作机可下载当前启动包并复用原配置。[工作机升级步骤](../integrations/comfyui/README.md#升级)

工作机分别按各自的 Compose 命令更新。ComfyUI 工作机使用同一个 Compose 项目和状态卷，重新启动后可从卷中的执行记录恢复。

### 清空平台

下面的示例适用于使用默认 SQLite 和本地媒体卷的基础版。先在各工作机目录用原启动参数执行 `down`，释放平台网络。如果需要保留平台数据，请先备份。清空平台时使用与启动该实例相同的 Compose 项目名和环境文件。

```sh
docker compose down --volumes
docker compose up -d --build --wait
```

在上述默认配置中，删除数据卷会一起删除账号、工作流、作品、任务、工作机密钥和媒体，重启后从空库建表。团队版使用其部署时的 Compose 文件和配置，包括启用过的 RustFS 配置。外部 PostgreSQL 和外部 S3 中的数据独立于 Compose 卷。这类部署要从空库开始，应指定新的空数据库和独立的媒体存储位置。

上传暂存在 `COMFYSHOP_DATA_DIR` 下的 `staging/`，容器默认使用 `/data/`。跨文件系统复制时，应用会在目标目录下的 `.comfyshop-publish/` 暂存文件，写完后再发布原件或缓存。数据卷须留出并发上传和视频处理所需的空间，并在重建容器时继续挂载。应用用文件锁识别正在使用的暂存目录，后台定期回收失去持有者的文件，并核对未确认的上传。

应用卷的 `thumbnails/`、`video-previews/` 合用一份容量配额，S3 的 `derived/` 使用同样大小的独立配额。派生文件在写入后开始计时，失效后按需重新生成。后台每约 60 秒清掉过期文件，超过容量时从最早写入的文件开始回收。写入高峰时总量可以短暂超过配额。两个 Compose 配置均可通过环境文件调整以下值。

| 环境变量                                 | 默认值                 | 用途                                                                                      |
| ---------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------- |
| `COMFYSHOP_DERIVATIVE_CACHE_MAX_BYTES`   | `536870912`（512 MiB） | 每层保留的派生文件总字节数。单个文件超过此值时直接返回当次生成结果。设为 `0` 时按需生成。 |
| `COMFYSHOP_DERIVATIVE_CACHE_TTL_SECONDS` | `604800`（7 天）       | 派生文件自写入起的有效期，读取和从 S3 恢复到本地时沿用原有效期。                          |

## 使用预构建镜像

将 [compose.image.yaml](../compose.image.yaml) 与 [compose.app.yaml](../compose.app.yaml) 保存在同一目录。设置 `COMFYSHOP_IMAGE` 为已经发布的版本或摘要，不使用浮动标签。以下用本机源码构建的 `comfyshop:local` 作示例。先执行下一节的构建命令，或把变量换成可拉取的镜像引用。

```sh
export COMFYSHOP_IMAGE=comfyshop:local
docker compose -f compose.image.yaml config --quiet
docker compose -f compose.image.yaml up -d --wait
curl --fail http://127.0.0.1:8688/api/v1/health
```

此文件默认只绑定 `127.0.0.1:8688`，数据卷随 Compose 项目命名。项目名默认为 `comfyshop`。与其他部署并行时指定不同的 `-p` 和 `COMFYSHOP_PORT`，并分别配置数据库。需要对外提供服务时，先按本文配置代理、公开地址与 HTTPS。

## 单独使用镜像

```sh
docker build --pull -t comfyshop:local .
docker run -d \
  --name comfyshop \
  --restart unless-stopped \
  -p 127.0.0.1:8688:8688 \
  --mount type=volume,source=comfyshop-data,target=/data \
  comfyshop:local
```

## 构建与验证

使用独立容器、动态回环端口和一次性匿名卷验证新镜像。脚本检查 ELF 机器类型、非 root 身份、主页、会话、CSRF、桌面路由隔离、项目写入及重启后登录。跨架构构建使用 `--pull` 并检查基础镜像告警。以下为 amd64 示例，ARM 主机原生构建可将两处架构均换为 `arm64`。

```sh
docker build --pull --platform linux/amd64 -t comfyshop:verify-amd64 .
python3 tooling/check-image.py comfyshop:verify-amd64 --arch amd64
```

加 `--benchmark` 在一次性容器内用同一账号创建共 49 个项目，按每页 24 条遍历游标，随后用四个并发客户端读取共 120 次。检查三页没有遗漏、重复或顺序变化，并输出请求时长的中位数和第 95 百分位。对比两个版本时固定架构、CPU、数据量和网络，分别保存日志。这个小样本只覆盖 SQLite 项目列表，不代表训练、生成、多团队或对象存储的吞吐能力。

Node.js 阶段按 `pnpm-lock.yaml` 构建前端，并从唯一的 Token 源文件生成邮件调色板。Python 阶段复制该调色板，按 `uv.lock` 安装 API 生产依赖，以非 editable 方式安装应用，并生成工作机和 Skill 的下载文件。运行镜像包含 API 的 Python 环境、迁移、媒体工具与完整 Web 产物，邮件运行不依赖 Node.js 或仓库路径。`COMFYSHOP_STATIC_DIR` 指向自定义 Web 构建目录时，请一并部署其中的 `downloads/` 目录。工作机和 Skill 分别安装到用户自己的设备。

验证安装页 `/skill`、`/downloads/install-comfyshop-skill.py` 和 `/downloads/comfyshop-skill.zip` 均能从部署地址访问。安装命令使用访问页面的来源地址，客户端设备需要能访问该地址。HTTPS 部署使用与网页相同的 Origin 和 Cookie 配置。

`.dockerignore` 排除密钥、数据库、运行状态、宿主机依赖和缓存。新库空数据约束由持久化测试覆盖；容器可在隔离数据卷验证注册登录、媒体上传、健康检查、停止与重建后的数据保留。

```sh
docker compose config --quiet
curl --fail http://localhost:8688/api/v1/health
pnpm check
pnpm test
pnpm build
```

官方参考见 [Compose 服务配置](https://docs.docker.com/reference/compose-file/services/)、[Compose 变量替换](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/)、[RustFS Docker 部署](https://docs.rustfs.com/en/installation/container/docker)、[uv Docker 集成](https://docs.astral.sh/uv/guides/integration/docker/)。
