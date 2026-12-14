# 贡献工作流、开发工具与接入工作机

## 选择入口

| 目标          | 先读或运行                                                                                          | 验收                                                         |
| ------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 分享工作流    | [导入指南](workflow-import-guide.md) 与[精选评测](curation.md)                                      | 从原图和样本复跑，记录参数、模型、授权与失败边界             |
| 贡献作品      | 在成功的执行中选择成品和封面，确认公开范围                                                          | 以访客检查展示内容、可下载的参考素材和隐藏项                 |
| 编写自动化    | [ComfyShop Skill](../integrations/skills/comfyshop/SKILL.md) 和下文的只读示例                       | 确认账号和空间，区分无权访问、空集合和请求失败               |
| 开发 Web 功能 | [类型化客户端](../packages/api-client/src/index.ts)                                                 | 个人与团队复用同一组件和提交路径，检查只读、可编辑、离线状态 |
| 接入服务      | [工作机协议](../libs/worker-protocol/comfyshop_worker_protocol/definition.py)                       | 领取、续租、上传、取消和异常恢复可复现                       |
| 本地化        | [Web 文案](../apps/web/src/app/locales/) 与 [API 文案](../apps/api/src/comfyshop_api/core/locales/) | 五种语言键名与插值参数一致，手机宽度下控件可读可操作         |

## 命令行与 Python

下面从仓库根目录访问自托管服务。`http://127.0.0.1:8688` 是同机部署示例。桌面客户端的私有地址与一次性启动链接不用于外部集成。先在个人终端交互登录，密码与 Cookie 不放在脚本、命令参数或问题报告中。

```sh
CLI=integrations/skills/comfyshop/scripts/comfyshop.py
SERVER=http://127.0.0.1:8688
python3 "$CLI" --server "$SERVER" call platform.health
python3 "$CLI" --server "$SERVER" login
python3 "$CLI" --server "$SERVER" account
python3 "$CLI" --server "$SERVER" call project.list --query limit=10
```

需要处理多个分页时，可以从源码复用 CLI 内部的 Python 客户端。它与当前仓库版本一起使用，只有 Python 标准库依赖。下面的程序复用同一平台会话，统计未归档项目数量。

```sh
PYTHONPATH=integrations/skills/comfyshop/scripts python3 - <<'PY'
from comfyshop import Client, connection_url

client = Client(connection_url("http://127.0.0.1:8688"))
if not client.session()["user"]:
    raise SystemExit("请先在同一平台登录")
print(sum(1 for project in client.pages("/projects", archived=False)))
PY
```

团队集成先调用 `team.list`，再按操作定义选择 `workspace_team`。读取他人共享空间时使用 `workspace_owner`。严禁把个人身份视为团队管理员。修改前读取最新版本，并复用客户端的 CSRF 和服务端权限检查。生成类操作先核对工作机、版本、输入、数量和可能的费用。中断后查询原有任务再决定是否重试，避免重复生成。

## Web 和 AI 客户端

在 Web 业务组件中复用现有空间上下文和请求缓存。单独验证请求时可以使用同源、只读的类型化入口。

```ts
import { createApiClient } from '@comfyshop/api-client';

const api = createApiClient();
const page = await api.projects({ limit: 10 });
console.log(page.items.length, Boolean(page.nextCursor));
```

在已登录的应用中运行。涉及接口变更时先更新 FastAPI 路由、类型与服务层校验，再运行 `pnpm api:generate`。对照 [OpenAPI](../packages/api-client/openapi.json)、[CLI 操作定义](../integrations/skills/comfyshop/scripts/comfyshop.py) 和调用处。新增 Skill 能力时从平台已提供的操作组合，限制结果数量，报告真实任务状态，保留实际操作人和空间。运行 `uv run --all-packages pytest apps/api/tests/test_skill.py`。

## 工作机与模型服务

1. 只需接入 ComfyUI 时，使用现有[独立工作机或插件](../integrations/comfyui/README.md)。新增上游模型时先检查现有提供商是否支持同类输入和输出。只有新的认证、执行协议或资源归属才需要独立适配。
2. 以 [RunningHub 适配器](../integrations/runninghub-worker/comfyshop_runninghub_worker/provider.py) 为例，在独立包描述 `WorkerDefinition`。明确站点、连接归属、允许的输入与输出，按[注册表](../apps/api/src/comfyshop_api/services/worker_types.py)和[架构说明](architecture.md#新增工作机)接入。平台 API 不引入模型或 GPU 依赖。
3. `prepare` 处理输入。`submit` 返回已受理的上游 ID。`poll` 跟踪状态。`download` 按大小限制写入原件并返回来源节点和摘要。仅在上游确定拒绝创建任务时使用 `SubmissionRejected`。连接中断不等于上游未受理。
4. 使用 [ServiceRunner](../libs/worker-protocol/comfyshop_worker_protocol/service.py) 管理任务租约，按工作机类型隔离令牌。凭据应只在执行所需的进程中使用，避免写进图、日志或返回给界面。
5. 测试空输入、缺模型、超额、断线、重复领取、租约过期、取消与部分成功。先跑本地协议测试，真实付费服务另用获授权的隔离环境验收。

```sh
uv run --all-packages pytest libs/worker-protocol/tests \
  apps/api/tests/test_worker.py apps/api/tests/test_runninghub.py \
  apps/api/tests/test_official_worker_concurrency.py
```

## 翻译与界面检查

补齐 `zh`、`zh-tw`、`en`、`ja`、`ko` 对应文案，保留作者作品原文。个人客户端专属文案放在 `apps/desktop`。使用正常入口依次切换语言，验证地址和当前空间不变，关注长译文、日期、数字、占位符和空结果。运行 `pnpm --filter @comfyshop/web test` 以及 `pnpm test:python apps/api/tests/test_languages.py apps/api/tests/test_languages_browser.py`，附上桌面和手机宽度的对照截图。
