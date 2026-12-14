# ComfyShop

**简体中文** · [English](README.en.md)

<p>
  <img src="packages/tokens/src/brand/comfyshop-logo.svg" alt="ComfyShop 图标" width="64" />
  <img src="packages/tokens/src/brand/comfyshop-wordmark.svg" alt="ComfyShop 字标" width="192" />
</p>

**把 ComfyUI 工作流变成能直接使用的创作表单。** 在本机选素材、改参数、看成品。和团队一起创作时，可以在自己的服务器上共享工作流、项目与 TV 分镜，保留每次执行的输入和输出。

[第一次使用](docs/quickstart.md) · [安装包与版本](https://github.com/ComfyShop-ORG/ComfyShop/releases) · [Docker 部署](#docker-快速启动) · [一分钟演示](docs/showcase/start.mp4) · [参与贡献](CONTRIBUTING.md) · [反馈问题](https://github.com/ComfyShop-ORG/ComfyShop/issues/new/choose)

[![GitHub Actions CI](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml) · [MIT 许可证](LICENSE)

![个人版精选案例](docs/showcase/cases.jpg)

## 从这里开始

| 使用场景         | 第一步                                                                                                                                                      | 运行条件                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 本机已有 ComfyUI | [个人客户端](apps/desktop/README.md) 自动连接本机，默认检测 `8188` 和 `8000`                                                                                | Apple 芯片 Mac 或 Windows x64      |
| 想先看看效果     | [四段演示和字幕](docs/showcase.md) · [样例与工作流](apps/desktop/starters/SOURCES.md)                                                                       | 浏览样片无需 GPU                   |
| 需要多人协作     | [Docker 快速启动](#docker-快速启动) · [团队部署](docs/docker-team-setup.md)                                                                                 | 自托管 Web 服务和可访问的工作机    |
| 准备接入工具     | [ComfyUI 工作机](integrations/comfyui/README.md) · [RunningHub](integrations/runninghub-worker/README.md) · [Skill](integrations/skills/comfyshop/SKILL.md) | 按接入方式配置账号、权限与执行环境 |

个人版第一次打开有两条示例。进入「工作流 → 精选案例 → 静物换景」，点「导入个人空间」。从项目里打开「商品换底色」，选蓝色水瓶试跑。也可以从账号菜单切换到只读的 Demo 团队，先看素材、结果和 TV 画布。

**七组案例，十二条工作流。** 七条改编自 ComfyUI 官方模板，五条由项目编写。九条无需额外模型，另外三条在详情里写明模型要求。案例含真实输出、输入与参数。详情见[筛选与复现方法](docs/curation.md)。客户端不会代装 ComfyUI 或下载模型。

界面支持简体中文、台湾繁体中文、英文、日文和韩文。精选案例提供简体中文和英文，作者内容保留原文。

## 从工作流到成品

1. **让流程可以复用。** 在 ComfyUI 调好节点并导出 API JSON。在 ComfyShop 导入后，作者可以整理表单字段、提示和默认值。工作流版本完成一次真实执行后即可发布，新草稿可以继续调试。
2. **从网页提交生成。** 选择工作流，填写提示词、参考素材和其他参数。ComfyUI 工作流使用自己的在线工作机，RunningHub 工作流使用自己在相应站点的连接，官方模型由平台分配工作机。提交后可以跟踪排队和执行进度。
3. **追溯每一次执行。** 一次提交可以执行多次。每次执行都保留工作流版本、实际参数和原始输出，包含种子的流程会保留实际使用的种子。在「我的 → 结果」里，即使同一批次后续失败，也能查看先前成功的结果，并从历史执行载入参数重跑。
4. **按需共享作品。** 从一次成功执行中选择成品和封面。网页默认选中「公开完整输入（含素材）」，访客可查看参数并下载列出的参考文件。选择「公开参数」或「仅公开成品」可让参考文件保持私有。

作者可按 [工作流导入与验收指南](docs/workflow-import-guide.md) 准备源图、配置表单和样例，并验证新版本。工作流、任务和成品的详细规则见 [功能与使用](docs/requirements.md)。

## 运行

### Docker 快速启动

在安装了 Docker 和 Docker Compose 的机器上启动平台。下面的命令仅供同机试用。让其他设备接入前，先按[部署指南](docs/deployment.md)配置网络、允许的来源和公开地址，再修改监听地址。

```sh
git clone https://github.com/ComfyShop-ORG/ComfyShop.git
cd ComfyShop
COMFYSHOP_BIND=127.0.0.1 docker compose up -d --build --wait
```

1. 打开平台地址，在登录弹框创建账号。平台和工作机同机运行时，可在该机器上打开 `http://127.0.0.1:8688`。工作机在另一台机器上时，使用工作机能访问的服务器 IP 或域名打开网页。
2. 在「工作机」页下载启动包。包内 `worker.json` 默认记录下载时访问的平台地址，也可用 `COMFYSHOP_PUBLIC_URL` 指定对外地址。在已运行 ComfyUI 的 GPU 机器上解压并启动，再到网页确认接入。
3. 在「我的 → 工作流」导入 **ComfyUI API JSON**。从图片输入、结果、资产库或 TV 打开「图片编辑」。裁剪、调色、标注和多图层合成可直接在浏览器完成。局部重绘和智能扩图使用当前空间的工作机，需先安装 [Qwen 节点与模型](docs/deployment.md#图片编辑)。生成后可继续编辑或撤销，点击「应用到输入」只替换选中的图片。

基础版默认将 SQLite 和媒体保存在挂载到 `/data` 的数据卷中，也可使用外部 S3 兼容存储。团队版使用 PostgreSQL，可选本地文件、本地 RustFS 或外部 S3，拥有独立的配置示例。公开工作流和作品可由任何能访问该实例的访客浏览。用于团队内部时，将实例放在团队可访问的网络或访问控制之后。端口、HTTPS 和备份见 [Docker 部署](docs/deployment.md)。

### 本地开发

使用 Node.js 22.13+（22.x）或 24+、pnpm 12.21.0、uv，以及 `.python-version` 指定的 Python 3.12。本地 API 处理视频或运行视频相关测试时，需要 `ffmpeg` 和 `ffprobe`。

```sh
pnpm install --frozen-lockfile
uv sync --all-packages --locked
pnpm dev
```

默认开发网页为 `http://127.0.0.1:5173`，API 文档为 `http://127.0.0.1:8688/docs`。使用 `pnpm build` 和 `pnpm start` 可在本机启动同源的生产构建。

## 界面与演示

| [整理素材与项目](docs/showcase/start.mp4) | [编辑图片](docs/showcase/edit.mp4)         |
| ----------------------------------------- | ------------------------------------------ |
| ![项目素材](docs/showcase/project.jpg)    | ![调色与另存](docs/showcase/editor.jpg)    |
| [TV 三镜头预演](docs/showcase/tv.mp4)     | [浏览 Demo 团队](docs/showcase/spaces.mp4) |
| ![TV 画布](docs/showcase/storyboard.jpg)  | ![Demo 团队](docs/showcase/demo.jpg)       |

[手机宽度下的案例页](docs/showcase/mobile.jpg) · [团队公开目录](docs/screenshots/desktop-catalog.jpg) · [演示字幕与离线站点](docs/showcase.md)

## 连接工作机

从「工作机」下载启动包。工作机可独立运行，也可作为 ComfyUI 插件接入。模型和自定义节点安装在执行该流程的 ComfyUI 环境中。每个账号可以绑定多台工作机，并选择本次任务由哪一台执行。安装方式、手动接入和连接恢复见 [工作机文档](integrations/comfyui/README.md)。

## 安装并使用 Skill

在部署实例打开「账户 → 安装 Skill」或访问安装页 `/skill`，配置 Codex 或 Claude Code。Skill 使用自己的登录会话，沿用对应账号权限，可以查询工作流、准备多组参数、提交生成任务及取回成品。每组不同输入会作为独立任务入队。 [Skill 用法](integrations/skills/comfyshop/SKILL.md) · [平台操作](integrations/skills/comfyshop/SKILL.md#命令行子技能)

## 数据与迁移

通过 `.env.example` 可查看平台的环境变量和数据位置。数据库与媒体随部署持久化。生产启动时执行 Alembic 迁移。需要保留数据时，按部署方式备份数据库和媒体。 [部署和备份](docs/deployment.md) · [环境变量示例](.env.example)

## 目录与检查

| 目录           | 内容                                               |
| -------------- | -------------------------------------------------- |
| `apps/desktop` | 个人客户端与精选案例                               |
| `apps/web`     | React 界面                                         |
| `apps/api`     | FastAPI、任务与权限规则、Alembic 迁移              |
| `packages`     | 类型化 API 客户端、组件和设计 tokens               |
| `integrations` | ComfyUI、官方、RunningHub 工作机和外部客户端 Skill |
| `libs`         | 工作机共用协议、平台媒体处理库                     |

```sh
uv run --all-packages playwright install --only-shell chromium
pnpm check
pnpm format:check
pnpm test
pnpm build
pnpm site:build
pnpm site:test
```

GitHub Actions 还会核对 OpenAPI 生成结果和数据库模型是否与迁移一致。 [架构](docs/architecture.md) · [设计规则](docs/design-system.md) · [验证说明](docs/verification.md) · [CI 工作流](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml)

## 社区

[贡献指南](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md) · [安全报告](SECURITY.md) · [路线图](ROADMAP.md) · [更新记录](CHANGELOG.md) · [开发与扩展](docs/extensions.md) · [构建与发布](docs/release.md) · [开源成熟度审计](docs/open-source-audit.md)

## 许可证

ComfyShop 源码采用 [MIT 许可证](LICENSE)。案例素材与上游模板的来源和许可见[素材清单](apps/desktop/starters/SOURCES.md)。模型与第三方组件按各自的许可使用。
