# 候选版本构建与发布

## 版本与范围

产品候选版本由桌面端 `tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 和 [CHANGELOG](../CHANGELOG.md) 共同标识。API、工作机与协议包有各自的版本。案例包版本由 `apps/desktop/starters/library.json` 决定。发布时从当前提交构建整个集合。

以 `v0.2.0-alpha.2` 为示例，在仓库根目录运行以下检查。使用独立的数据目录和全新数据库，避免连接已有部署。本轮以新装与同版本的备份恢复为验收范围。旧部署应保留独立备份。

```sh
pnpm install --frozen-lockfile
uv sync --locked --all-packages
uv run --all-packages python tooling/release.py --tag v0.2.0-alpha.2
pnpm check
pnpm format:check
pnpm check:infra
pnpm check:deps
pnpm test
pnpm build
pnpm site:build
pnpm site:test
```

工作机租约竞争、迁移和媒体恢复使用一次性 PostgreSQL 实例，变量与命令见[验证说明](verification.md)。安装包由各目标系统执行 `pnpm desktop:build`，再执行 `uv run --all-packages python tooling/release.py --desktop` 核对摘要并复制组件清单。在 macOS 验证磁盘映像和安装后的启动，在 Windows 验证安装、首次启动、退出和卸载。参见[个人版指南](../apps/desktop/README.md)。本机安装包默认只供开发验收。

## 自动化产物

公开快照的主分支可以手动运行 [Release candidate](../.github/workflows/release.yml)。输入完整版本，两个写入选项默认都关闭。流程只读检出当前提交，核对版本并复用 [CI](../.github/workflows/ci.yml) 与[桌面构建](../.github/workflows/desktop.yml)。Linux amd64 与 arm64 分别在对应架构的执行器上构建并做[镜像自检](deployment.md#构建与验证)。

- `release-candidate` 包含两种安装包、各自的摘要和组件清单、离线站点、单独案例 ZIP、镜像部署文件、项目许可与 `SHA256SUMS`。只收集列明的文件。安装包缺失、摘要不匹配、站点内的案例与单独 ZIP 不一致都会阻断汇总。
- `draft` 仅在明确选择时创建指向当前提交的预发布草稿。发布说明要写明安装环境、已知限制、版本变化和复现入口。校验签名、公证、授权、依赖来源与分发材料后再决定是否公开。
- `publish_images` 会将两种已自检的镜像推送至当前仓库名对应的 GHCR 路径，再创建版本索引。例 `ghcr.io/comfyshop-org/comfyshop:v0.2.0-alpha.2` 仅用于说明命名规则。部署前核对索引中两个平台及实际摘要，优先用摘要配置 `COMFYSHOP_IMAGE`。镜像可见性由仓库管理员设置。
- [Showcase](../.github/workflows/pages.yml) 单独生成[静态站点](showcase.md#案例站与离线包)，发布时不需要运行应用服务。案例和演示不会提交访客任务。

## 下载后核对

在解压后的候选包根目录运行 `shasum -a 256 -c SHA256SUMS`（macOS）或 `sha256sum -c SHA256SUMS`（Linux）。Windows 在 PowerShell 中运行以下示例，核对独立安装包。

```powershell
$installer = 'ComfyShop-Personal-windows-x64-setup.exe'
$expected = (Get-Content "$installer.sha256").Split(' ')[0]
if ((Get-FileHash $installer -Algorithm SHA256).Hash -ne $expected) { throw 'Checksum mismatch' }
```

摘要用于检查下载一致性，另需核对发布来源与平台签名。回退时保留当前数据副本，使用原环境的程序、数据库与匹配的媒体备份启动独立实例，先检查登录、权限、项目和原件，再恢复流量。
