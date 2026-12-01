# ComfyShop 工作机

同一份运行代码支持独立入口和 ComfyUI 自启动插件。工作机需要能访问平台和 ComfyUI。可在网页确认接入后取得 API Key，也可预先配置密钥。ComfyUI 地址默认 `http://127.0.0.1:8188`。

通过 Docker Compose 部署时，在本目录的 `.env` 中填写 App 地址、工作机密钥和 ComfyUI 地址，再用本目录的 `compose.service.yaml` 启动。执行恢复记录由当前 Compose 项目的 `comfyui-worker-state` 卷保存。 [Docker 部署](../../docs/deployment.md#comfyui-工作机)

## 从网页安装

1. 在工作机上启动 ComfyUI，核对其服务地址，工作机默认使用 `http://127.0.0.1:8188`。使用支持客户端指定 `prompt_id` 和按 ID 中断的版本。使用 Comfy Desktop 安装时选择 Local（本地）。 [ComfyUI 官方安装指南](https://docs.comfy.org/installation/desktop/overview) · [执行与恢复](#执行与恢复)
2. 用工作机能访问的平台地址登录，在“工作机”页下载工作机压缩包。包内 `worker.json` 默认写入下载时的平台地址。设置 `COMFYSHOP_PUBLIC_URL` 可指定包内地址。 [部署配置](../../docs/deployment.md#端口与配置)
3. 将压缩包解压到个人目录，按下表启动。没有密钥时，工作机会申请接入。
   - 本机有桌面环境时自动打开浏览器，登录后确认接入。已有工作机时，新实例请选择“新增工作机”。重装且没有原 `worker.json` 时，停止原进程，等原工作机离线且空闲后，在“接入方式”中选择对应的“重新连接”选项。
   - 远程登录或没有显示器时，窗口里显示二维码、地址和接入代码。用手机扫码，或在任意设备的浏览器打开该地址确认。平台与工作机同机运行且使用 `127.0.0.1` 等回环地址时，终端只显示地址和代码。在其他设备确认时，将浏览器地址的开头换成可访问的平台地址。
   - 也可以在“工作机”页选择“手动添加”，下载含 API Key 的 `worker.json` 覆盖启动文件旁的同名文件。已有密钥时不再申请接入。

   确认后密钥写入 `worker.json`，以后启动直接连接。重新连接会换发密钥，保留原工作机的名称、默认设置和排队任务。同一台设备上的多个实例各用一份配置。配置含 API Key，请保存在仅个人可访问的位置。接入申请 10 分钟内有效，过期后重新启动即可。

4. 保持 ComfyUI 和工作机窗口开启。网页收到 0.1.2 及以上版本的工作机心跳后，列表显示连接状态和操作系统图标，详情显示节点数。连接失败时查看启动窗口的提示并核对配置。重置密钥后结束旧进程，用新配置覆盖 `worker.json` 后重新启动。

| 工作机系统                      | 启动方式                                                 |
| ------------------------------- | -------------------------------------------------------- |
| Windows x64                     | 双击 `start.cmd`                                         |
| macOS（Apple Silicon 或 Intel） | 双击 `start.command`，也可在解压目录运行 `sh ./start.sh` |
| Linux（glibc，x64 或 ARM64）    | 在解压目录运行 `sh ./start.sh`                           |

首次启动需联网。启动器可复用已安装的 uv 和 Python 3.12，缺少时下载所需工具。Linux 自动下载 uv 需要 curl。启动器在解压目录创建 `.venv`，使用从 `uv.lock` 导出的依赖版本和哈希。[uv 安装指南](https://docs.astral.sh/uv/getting-started/installation/)

### 后台运行

先用启动包连接平台并保存 `worker.json`，再停止前台工作机。用同一份启动包执行下表的安装命令。后台工作机使用当前系统账号，保留原配置、任务恢复记录和签名更新入口。

| 系统    | 安装并启动后台工作机                   | 自动启动条件           |
| ------- | -------------------------------------- | ---------------------- |
| Windows | `start.cmd --service install`          | 当前用户登录           |
| macOS   | `sh ./start.command --service install` | 当前用户登录           |
| Linux   | `sh ./start.sh --service install`      | systemd 用户管理器启动 |

将 `install` 换成 `status`、`stop`、`start` 或 `remove` 可查看、停止、重新启动或移除后台服务。停止后可手动恢复，下次登录或用户管理器启动时也会重新运行。移除会取消自动启动。安装时输出日志目录，`worker.log` 和签名启动器的 `launcher.log` 写在该目录。单个文件达到 2 MiB 时轮转，保留最近两份轮转日志。可通过 `COMFYSHOP_WORKER_LOG_LEVEL` 调整级别，默认 `INFO`。服务进程异常退出时由系统重新启动。ComfyUI 按其本机配置启动，就绪后工作机自动开始接单。网页的工作机详情可查看平台连接、ComfyUI 状态、节点同步时间和最近一次上报的启动错误。

移动安装目录前先移除后台服务，在新目录重新安装服务。

网页下载包在 `pnpm dev`、`pnpm build` 和 Docker 构建时生成。单独重建下载包时，从仓库根目录运行 `uv run --no-project python tooling/build-worker.py`。

### 更新工作机

管理页显示工作机最后上报的运行版本。平台提供签名发布包时，可在工作机操作菜单点选新版。当前任务完成交付后，启动器安装并校验新版，再切换继续领取。新版就绪前的失败会回到原版本，页面显示原因，可重新请求更新。

更新的程序和依赖保存在状态目录的 `updates/` 内。安装签名包后，通过带公钥的启动入口运行。通过 Python 直接运行源码或 wheel 的实例按原安装方式更新。

## 独立入口

Python 3.12 或以上版本可以直接运行工作机源码。适用于下载包启动器覆盖范围以外的系统，也可用于手动安装。

1. 登录平台，在“工作机”添加机器并下载配置，也可从“连接设置”单独复制 API Key。每台工作机使用独立密钥。
2. 将下面配置保存为本目录外的 `worker.json`，设为仅当前用户可读（macOS/Linux 为 `chmod 600`）。

```json
{
  "serverUrl": "http://127.0.0.1:8688",
  "comfyUrl": "http://127.0.0.1:8188",
  "apiKey": "替换为工作机的 API Key"
}
```

在仓库的 `integrations/comfyui` 目录安装并启动，使用 Python 3.12 或以上版本。

macOS / Linux：

```sh
python3 -m venv .venv
.venv/bin/python -m pip install ../../libs/worker-protocol .
COMFYSHOP_WORKER_CONFIG=/absolute/private/worker.json .venv/bin/python -m comfyshop_worker
```

Windows PowerShell（`python` 需为 3.12 或以上版本）：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install ../../libs/worker-protocol .
$env:COMFYSHOP_WORKER_CONFIG = "C:\private\worker.json"
.\.venv\Scripts\python.exe -m comfyshop_worker
```

独立安装 wheel 后可以直接运行 `comfyshop-worker`，`--once` 表示处理一次领取后退出。密钥保存在仅当前用户可读的配置文件或工作机进程环境中。

### 工作机配置

工作机从自己的进程环境读取配置。进程环境变量优先于 JSON 中的对应字段。[配置加载代码](comfyshop_worker/config.py)

| 环境变量                              | JSON 字段                 | 取值与默认值                                                             |
| ------------------------------------- | ------------------------- | ------------------------------------------------------------------------ |
| `COMFYSHOP_WORKER_CONFIG`             | —                         | 可选的 JSON 文件路径。文件根节点须为对象。                               |
| `COMFYSHOP_SERVER_URL`                | `serverUrl`               | 平台 HTTP(S) 地址，默认 `http://127.0.0.1:8688`。地址只包含连接信息。    |
| `COMFYSHOP_COMFY_URL`                 | `comfyUrl`                | ComfyUI HTTP(S) 地址，默认 `http://127.0.0.1:8188`。地址只包含连接信息。 |
| `COMFYSHOP_API_KEY`                   | `apiKey`                  | 接入后的密钥，首次接入时可省略。                                         |
| `COMFYSHOP_WORKER_STATE_DIR`          | `stateDir`                | 可写的私有状态目录，默认 `~/.local/share/comfyshop/worker/<密钥摘要>/`。 |
| `COMFYSHOP_EXECUTION_TIMEOUT_SECONDS` | `executionTimeoutSeconds` | 有限正数，单位秒，默认 `3600`。JSON 可使用数字或表示数字的字符串。       |

首次接入时，省略环境变量 `COMFYSHOP_API_KEY`，并用 `COMFYSHOP_WORKER_CONFIG` 指定可写的配置文件路径。确认接入后，密钥写入该文件的 `apiKey` 字段。网页启动包的启动脚本已设置配置路径。

连接地址采用无内嵌凭据的 URL。状态目录中的 `active.json` 用于重连后的恢复，记录包含租约凭据。

## ComfyUI 插件入口

从仓库根目录用 ComfyUI 的 Python 运行 `python -m pip install ./libs/worker-protocol ./integrations/comfyui`，再将 `integrations/comfyui` 源码目录复制为 `ComfyUI/custom_nodes/ComfyShop`。在启动 ComfyUI 的同一环境设置 `COMFYSHOP_WORKER_CONFIG` 或上述环境变量，再启动 ComfyUI。

插件模式直接使用 ComfyUI 的 Python 环境，不需要创建上面的独立虚拟环境。

插件等待 ComfyUI HTTP 服务就绪后自动连接，不增加工作流节点。既没有 `COMFYSHOP_API_KEY` 也没有 `COMFYSHOP_WORKER_CONFIG` 时不启动；配置文件里还没有密钥时，接入地址和代码写入 ComfyUI 的日志，确认接入后自动开始工作。独立入口与插件入口二选一；同一状态目录的文件锁会防止重复启动。平台每个密钥同时只分配一个任务。

配置示例使用平台与 ComfyUI 的回环地址。跨机器部署时，将 `serverUrl` 改为工作机可访问的平台地址，将 `comfyUrl` 设为工作机可访问的 ComfyUI 地址。使用 Host 白名单时，把平台 IP 或域名加入 `COMFYSHOP_ALLOWED_HOSTS`。

## 执行与恢复

- 仅执行平台分配给当前机器的 API 格式 JSON。编辑器 JSON 可以入库，但需在 ComfyUI 导出 API 格式后运行。
- 工作机一次上报完整节点目录，包括基础类型输入和 `Autogrow` 媒体端口的槽位声明。网页可按原生 API 图已接好的素材路径提供可增减输入。节点目录在启动和每次领取后刷新，升级平台或安装节点、模型后可重启工作机更新网页定义。
- 任务使用冻结的节点输入与编译图，`executionCount` 表示完整执行次数。每次执行直接应用 `executionSeeds` 对应位置提供的种子，十进制字符串在工作机转换为精确整数。
- 图片、视频、FLAC、WAV、MP3 和 GLB 模型素材从平台私有接口下载，工作机校验原始字节后上传到 ComfyUI 的任务专属输入目录。素材类型与大小同时受平台和 ComfyUI 自身限制；不要通过表单复用宿主机上的私人文件路径。
- 平台从所选种子开始逐次加一，超过字段上限后回到下限。工作流自身的批量尺寸保留。一个执行可输出多份图片、视频、FLAC、WAV、MP3 或 GLB。工作机沿用 ComfyUI 执行历史的输出顺序，并按输出节点保存的格式回传原件。WAV 成品需要工作流中有可写出 WAV 的节点。模型采集读取 ComfyUI 保存到输出目录的 GLB。
- 机器心跳与领取必须携带 `protocolVersion: 5`，任务心跳必须带 `executionIndex`。成功历史保留输出节点、输出槽、原文件描述和顺序；同一文件来自不同输出节点时保留各自来源。上传必须通过 `execution_index`、`output_node_id`、`output_slot`、`output_index` 明确绑定到相应执行；文件编号不能替代这些字段。
- 成品节点的历史描述提供 `filename`、`subfolder` 和 `type`。根目录的 `subfolder` 是空字符串。图片、视频和音频读取 `output` 或 `temp`，GLB 读取 `output`。
- 每次执行经 `/worker/tasks/{task}/executions/{index}/start` 绑定 ComfyUI prompt，全部成品上传后在该执行的 `/complete` 提交有序 `clientIds` 清单。平台确认最后一份清单时同时完成任务并释放工作机。重连优先确认平台状态，必要时使用持久化记录恢复原 prompt 和清单。
- 工作机保存成功执行的输出描述和平台已确认的文件编号。断线或重启后，跳过已确认的文件，按原清单回传剩余成品。回复丢失时用同一个文件编号和摘要重试。
- 平台在领取与补传响应中下发 `maxArtifactBytes`。工作机按该值限制每个原件的下载大小。
- 批次结束时如有未交付的原执行，工作机保留其 prompt 和回传记录，启动后核对本机历史。可恢复的文件会补传到原执行。平台允许补传的窗口与失败成品保留期一致，由 `COMFYSHOP_FAILED_ARTIFACT_TTL_SECONDS` 配置，默认 24 小时。
- 领取任务后请先让当前任务完成，再升级或切换工作机版本；跨版本更换输出描述格式不应发生在同一个活动日志中。
- 执行前检查节点与枚举模型选项，不安装模型或节点。来自服务器的节点错误、执行错误和中断会回报平台。
- 接收真实 WebSocket 事件并检查历史成功记录，下载原始输出后校验回传。平台 API 使用 `ffprobe` 验证视频和音频。Docker 镜像包含该命令，直接运行 API 时需要在平台环境中安装。
- 状态位于 `~/.local/share/comfyshop/worker/<密钥摘要>/`，可通过 `COMFYSHOP_WORKER_STATE_DIR` 或配置 `stateDir` 更改。里面有租约凭据，应保持私有。
- 工作机在发送 `/prompt` 前保存原 `prompt_id`。成功回执须确认同一个 ID，回执丢失后按原 ID 核对队列和历史。回执中的 ID 不符或提交无法确认时，工作机报告错误并保留原 ID 供补传核对。平台拒绝过期租约时，工作机结束该任务的跟踪并清理领取记录，待 ComfyUI 空闲后领取下一条任务。需要重新执行过期任务时，用户在页面再次提交。工作机密钥失效时停止接单。
- 已提交任务连续 15 秒不在 ComfyUI 队列及历史中时报告失败。平台或 ComfyUI 暂时出错时，工作机保留执行记录，从 3 秒开始逐次加倍等待，最长 60 秒。首次确认素材就绪、生成进度向前、首次取得成功历史或确认新的成品回传时重新计时。持续 15 分钟无进展后回报任务失败，再领取下一条。回报失败期间继续续租。还没领到任务时平台拒绝请求（例如协议版本不一致），同样逐次加长等待并在日志中说明。未预料的错误只影响当前任务。每次生成默认限时 3600 秒，通过 `executionTimeoutSeconds` 或 `COMFYSHOP_EXECUTION_TIMEOUT_SECONDS` 配置。开始时间写入 `active.json`，工作机重启后继续从该时间计算。超时后，工作机按本次执行的 `prompt_id` 请求停止。
- 断线恢复与停止依赖 ComfyUI 接受客户端指定的 `prompt_id`，并支持按 `prompt_id` 中断。
- 不清空队列、不卸载模型。用户在平台停止任务时，工作机按该次执行的 `prompt_id` 移除排队项，或向正在执行的 prompt 发出中断请求。租约过期等其他情况只停止跟踪。工作机等 ComfyUI 空闲后领取任务。

## 升级

等任务执行和成品回传完成后，停止 API 与工作机，备份平台数据库和媒体目录，再同步更新平台、网页与工作机。用原系统账号启动新版工作机，并继续使用原配置和私有状态目录。

- 从网页安装时，从更新后的平台下载启动包并解压到新目录。用原来的 `worker.json` 覆盖包内配置，再运行对应的启动文件。如果 `stateDir` 是相对路径，改为指向原状态目录的绝对路径。原配置丢失时，用新包申请接入并在网页选择重新连接原工作机。自定义 ComfyUI 地址等设置需重新填写。
- 独立安装时重新执行 `python -m pip install ../../libs/worker-protocol .`。插件模式更新 `custom_nodes/ComfyShop` 后重启 ComfyUI。

在网页确认原工作机重新上线。分别提交只输出 FLAC、WAV、MP3 或 GLB 的 API 格式工作流。音频工作流可通过表单上传相应格式的参考文件。确认音频可播放和拖动进度，GLB 可旋转预览，并下载原文件核对 SHA-256。发布成功的成品，用访客窗口打开作品链接。带封面图的作品可从成品列表打开 GLB。

工作机协议要求 `protocolVersion: 5`，其他版本的心跳和领取请求返回 422。领取响应按执行序号提供冻结的种子，并用正整数 `recoveryWindowSeconds` 指定允许补传的秒数。工作机在调用 ComfyUI 生成前核对这两项。
