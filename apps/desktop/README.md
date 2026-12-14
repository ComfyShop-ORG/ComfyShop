# ComfyShop 个人客户端

客户端随包提供网页、本机 API、工作机、Python 和 FFmpeg。使用者只需在同一台电脑上启动自己的 ComfyUI。模型、自定义节点和 ComfyUI 仍由使用者管理。

## 第一次打开

1. 打开 ComfyShop Personal，自动进入个人空间。首页展示个人工作流，可以直接打开示例或导入 ComfyUI 工作流。
2. 客户端依次请求 `127.0.0.1:8188` 和 `127.0.0.1:8000` 的 `/system_stats`。未发现 ComfyUI 时会继续等待，可以稍后再启动它。
3. 首页和工作机页的「本机 ComfyUI」按钮显示同一台工作机的连接状态。工作机上报可用状态和节点后显示已连接。点击按钮可指定端口，范围为 1 到 65535。选择「自动检测」并保存即可恢复默认顺序。
4. 选择输入素材并生成，从「我的结果」查看成品。执行期间禁止切换端口。选定实例断线后工作机会重试原地址。关闭窗口会停止客户端启动的服务，已运行的 ComfyUI 保持原样。

首次创建空间时导入两条私有工作流。两者都使用 ComfyUI 原生节点，无需下载模型。删除示例后重启不会自动补回。

| 工作流             | 输入和默认输出                           | 封面来源                                                                                                                                                           |
| ------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 图片放大 · Lanczos | 一张图片，宽高各放大两倍                 | The Met [《鸢尾花》](https://www.metmuseum.org/art/collection/search/436528)，Vincent van Gogh，1890 年，[Open Access](https://www.metmuseum.org/hubs/open-access) |
| 四图拼接 · 2 × 2   | 四张图片按行排列，居中裁切为 1024 × 1024 | 项目内 `apps/web/src/assets/studio/mei-*.webp` 的四张表情素材                                                                                                      |

示例分别改编自 [ComfyUI 官方模板](https://github.com/Comfy-Org/workflow_templates) 的 `utility_interpolation_image_upscale` 和 `utility_image_stitch`，以 API 图谱保存，补充可选择的输入和保存节点。模板许可见 [starters/LICENSE](starters/LICENSE)。封面由 ComfyUI 运行图谱生成，用户的任务历史从空白开始。

## 精选案例和 Demo

- 首页的「精选案例」提供七组案例、十二条工作流和二十四份实测结果。选择工作流或样例可对照不同输入的效果。未运行 ComfyUI 时仍可浏览、播放和导入。
- 点「在 Demo 中查看」进入只读团队项目，直接打开「参考素材」。使用已有空间菜单切换 Demo 与个人空间。Demo 没有单独登录入口。样片作为素材保存，不占用任务队列。
- 点「导入个人空间」会在当前设备创建项目和 TV 画布，关联工作流、输入素材和参考结果。可在项目的「工作流」中选择工作流，或从案例详情打开 TV，用已连线的第一组素材重新生成。重复点击打开原项目，不改动编辑过的内容。删除项目后可再次导入。
- 九条工作流使用原生节点且无需额外模型。抠图、单目深度和短片放大需按详情中的相对路径放置模型。案例不自动下载权重，也不自动提交任务。详情和导出方法见[案例验收](../../docs/curation.md)与[来源说明](starters/SOURCES.md)。
- 菜单和操作提供五种界面语言。案例文案提供简体中文和英语。桌面版预置项目及工作流名称采用中文，个人导入会根据当前语言选用中文或英文。

## 数据与接口

桌面端使用独立 SQLite 数据库。macOS 默认目录为 `~/Library/Application Support/org.comfyshop.desktop/`，Windows 为 `%LOCALAPPDATA%\org.comfyshop.desktop\`。测试可用 `COMFYSHOP_PERSONAL_DATA_DIR` 指向独立的绝对路径。目录中的工作机凭据和连接密钥需与数据库一起保管，排查问题可查看其中的 `logs/`。

本机 API 只监听 `127.0.0.1`，默认端口为 `18724`，被占用时由系统分配空闲端口。原生窗口通过一次性启动链接领取会话。普通浏览器直接访问本机地址不会获得会话。

工作机、会话、工作流导入和任务提交复用项目原有实现。公共工作机接口不管理本机进程的目标端口，桌面运行时单独提供 `/_desktop/comfy` 读写设置。桌面构建在 [vite.config.mts](vite.config.mts) 中接入首页与工作机页，保持原有顶部导航。公共网页和 OpenAPI 不加载这些扩展。

## 本机打包

在目标平台的仓库根目录运行以下命令。需要 Node.js 24、仓库指定的 pnpm、uv、稳定版 Rust 及 PATH 中的 `ffmpeg` 和 `ffprobe`。

- Apple 芯片 Mac 需要 Xcode 命令行工具和 Homebrew 的 FFmpeg。安装包面向 macOS 13 及以上版本，采用本机临时签名，未公证。
- Windows x64 需要 MSVC C++ 构建工具、Windows SDK、WebView2 和 [静态 FFmpeg](https://www.gyan.dev/ffmpeg/builds/)。使用 [Tauri NSIS](https://v2.tauri.app/distribute/windows-installer/) 生成当前用户安装包，默认未签名。

```sh
pnpm install --frozen-lockfile
uv python install 3.12
pnpm desktop:build
```

脚本按主机系统选择构建目标，首轮需要联网获取依赖。安装包及其 SHA-256 校验文件写入 `apps/desktop/dist/`，分别为 `ComfyShop-Personal-macos-arm64.dmg` 或 `ComfyShop-Personal-windows-x64-setup.exe`。macOS 将磁盘映像里的应用拖到「应用程序」后启动。

也可在 GitHub Actions 手动运行 [Desktop installers](../../.github/workflows/desktop.yml)，选择 `windows-2022` 或 `macos-15`。流程上传构建产物，Windows 还会静默安装并再次检查运行环境。公开分发前应核对所打包的 FFmpeg 及其依赖的许可、签名和分发材料。

## 构建材料

运行目录的 `components.json` 列出打包的 Python 分发包、Rust 构建与运行依赖，以及媒体目录的文件摘要。自检在打包前和安装验证时逐个核对摘要。`media/FFmpeg.txt` 记录工具版本、功能开关和程序报告的许可，标准 Homebrew 与 Windows 静态发行目录中可识别的许可文件一起复制。Python 组件的许可文件仍在各包的 `.dist-info` 目录，网页模型声明见 `web/licenses`，样例来源见 `starters/SOURCES.md`。

组件清单用于定位依赖，许可字段可能为空。对外分发前应核对[FFmpeg 说明](https://ffmpeg.org/legal.html)和实际构建开关，补齐与二进制匹配的源代码、构建说明、库许可与署名。不要用 ComfyShop 自身的 MIT 许可替代第三方条款。

## 验证

```sh
uv run --no-project --python 3.12 tooling/curate.py verify
uv run --locked --all-packages pytest -q apps/desktop/test_desktop.py
pnpm exec tsc -p apps/desktop/tsconfig.json
uv run --no-project --python 3.12 tooling/check-desktop.py apps/desktop/runtime
```

最后一条命令需要先构建客户端。自检使用包内解释器和临时数据目录验证首页、会话、工作机和进程退出。端到端验收需启动真实 ComfyUI，在首页分别运行两条示例，核对每次提交只新增一个任务及对应的成品。切换到自定义端口后重启，确认端口和工作机保留，示例数量不变。
