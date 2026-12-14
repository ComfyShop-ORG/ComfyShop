# 实机演示与复跑

演示素材来自个人客户端自带的网页与本机服务。画面由 Chromium 录制，操作经过剪辑，停留和等待时长不用于衡量执行速度。视频为无声 H.264，提供中英文 WebVTT 字幕。所有人物、作品和图谱的来源见[样例授权清单](../apps/desktop/starters/SOURCES.md)。

| 主题                             | 时长  | 画面与操作                                       | 字幕                                                          |
| -------------------------------- | ----- | ------------------------------------------------ | ------------------------------------------------------------- |
| [第一次生成](showcase/start.mp4) | 60 秒 | 检查连接、导入静物案例、选择蓝色水瓶、生成与预览 | [中文](showcase/start.zh.vtt) · [EN](showcase/start.en.vtt)   |
| [编辑器](showcase/edit.mp4)      | 23 秒 | 调整花瓶的对比度和色温，另存版本                 | [中文](showcase/edit.zh.vtt) · [EN](showcase/edit.en.vtt)     |
| [TV 分镜](showcase/tv.mp4)       | 28 秒 | 导入表情、声音和短片，用保存的视角检查节奏       | [中文](showcase/tv.zh.vtt) · [EN](showcase/tv.en.vtt)         |
| [Demo 团队](showcase/spaces.mp4) | 23 秒 | 切换到只读团队，浏览工作流，把案例复制到个人空间 | [中文](showcase/spaces.zh.vtt) · [EN](showcase/spaces.en.vtt) |

## 复跑与更新素材

先按[桌面构建指南](../apps/desktop/README.md)生成运行环境。安装开发依赖、Chromium 和支持 libx264 的 FFmpeg。准备**专用的空闲 ComfyUI**，关闭第三方节点，使用独立的输入、输出和模型目录。下面的 `8190` 是示例端口，必须显式传入。只使用回环地址。

```sh
uv sync --locked --all-packages
uv run --all-packages playwright install chromium
uv run --all-packages python tooling/showcase.py verify --comfy-port 8190 --workflow product-background
uv run --all-packages python tooling/showcase.py record --comfy-port 8190 --output dist/showcase
```

- `verify` 为每条指定的工作流通过页面提交首组素材。检查单次提交、任务完成、执行记录和结果原件 SHA-256。可重复传入 `--workflow`。省略时复跑全部工作流，须事先按 [library.json](../apps/desktop/starters/library.json) 准备三份模型。加 `--all-samples` 验证所有输入，`--report` 指定新建 JSONL 报告路径，`--strict-reference` 要求解码摘要与参考环境相同。详见[内容回归与人工评审](curation.md#内容回归与人工评审)。
- `record` 使用无需额外模型的案例，真实提交一次商品换底色任务，保存演示、字幕和截屏。可用 `--bundle` 指定客户端运行目录，默认 `apps/desktop/runtime`。输出目录默认 `dist/showcase`，在下一次 `pnpm build` 前取走需要保留的结果。
- 两种命令都创建临时的本地账号、数据库与素材目录，退出后移除。任务会占用专用工作机，ComfyUI 自己的历史、输入和输出由运行者管理。不要连接共享队列。测试失败的画面与日志先在本机排查，避免发布个人数据。

## 更新检查

案例清单变动后，先复跑受影响的工作流，再按脚本中同一组镜头生成两种字幕。抽查每次切镜、结果与原图的差异、手机宽度、字幕时间和翻译。审阅后只替换 `docs/showcase` 下对应的 MP4、VTT 和 JPG 文件。面向社区的短文应明确案例名、输入、模型、局限及复现入口。网站和案例页的文案来自清单，一次修改后重新生成。

## 案例站与离线包

在仓库根目录安装锁定依赖后运行以下命令。首次运行需要安装 Playwright Chromium。构建复用设计令牌、媒体瀑布流、精选案例清单和现有 Markdown 文档。站点只提供浏览和下载，自托管服务与客户端均不依赖它。

```sh
pnpm site:build
pnpm site:test
python3 -m http.server 8080 --bind 127.0.0.1 --directory apps/web/showcase/dist/site
```

打开示例地址 `http://127.0.0.1:8080/` 或将 `apps/web/showcase/dist/ComfyShop-site.zip` 解压后直接打开 `index.html`。首页、案例、字幕与入门指南有中英文两版，其他文档沿用仓库原文。离线包包含样片、输入、工作流和独立案例 ZIP。模型、源码仓库及软件版本下载链接需要联网。

`COMFYSHOP_SITE_URL` 默认为空。设置为实际公开的 HTTPS 根地址（可含子路径）后，构建生成规范链接、社交卡片地址和 `sitemap.txt`。内容、预览图和来源跟随案例清单更新。[Showcase 工作流](../.github/workflows/pages.yml)默认仅生成可下载产物。在仓库将 Pages 的来源设为 GitHub Actions 后，可从主分支手动勾选发布。生产部署前检查站点地址、两种语言、字幕和许可。
