# Changelog · 更新记录

## v0.2.0-alpha.2 · 候选版本 / Candidate

- 新增个人客户端，首次打开自动建立本机会话并连接已有的 ComfyUI。支持指定端口，保留个人数据和工作机身份。桌面程序与团队服务使用独立数据目录。
- 提供 Apple 芯片 macOS 和 Windows x64 的打包入口、校验文件及启动自检。
- 允许通过摘要校验的缓存离线准备网页模型。公开 CI 使用临时数据库并扫描源码快照。

- 提供七组可整包导入个人空间的案例与只读 Demo 团队。十二条工作流含七条 ComfyUI 模板改编，九条无需额外模型。
- 新增四段双语实录、离线案例站、创作指南和社区贡献入口。
- 纳入桌面包组件清单、镜像架构与重启自检，以及三份依赖锁的告警核对。

The desktop app opens a local workspace and detects an existing ComfyUI instance. Builds support macOS on Apple silicon and Windows x64. Web builds can reuse verified model files offline. Public CI scans a source snapshot and runs tests with a disposable database. Seven cases bring twelve workflows into a read-only Demo team or an editable personal project. Nine require no extra model weights. The offline showcase includes four captioned tours and reproducible inputs. Build checks cover component inventories, image architecture, persistence and dependency advisories.

## v0.2.0-alpha.1

当前开发线的本地基线标签，包含个人与团队空间、项目、TV 画布、工作机、Skill 和五种界面语言。桌面端在这个标签之后加入。此开发线采用全新安装。请保留旧部署的数据库和媒体备份，使用独立的新数据目录或数据库，避免将旧版数据卷直接挂到新实例。

This is the development baseline for personal and team spaces, projects, TV, workers, Skill and five UI languages. Desktop work follows this tag. Use a fresh database and data directory for this line. Preserve the previous installation and its backups separately.
