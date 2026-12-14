---
name: comfyshop-cli-workflows
description: 通过 ComfyShop 命令行管理工作流版本、导入、布局、收藏、发布和提示词库预设。
---

# 工作流与提示词库

命令沿用[主技能的命令行约定](../../SKILL.md#命令行约定)。

## 工作流

API 默认使用部署的语言设置。可在子命令前传入 `--language zh`、`--language zh-tw`、`--language en`、`--language ja` 或 `--language ko`，用于官方条目、服务端错误等展示文案。工作流、任务、结果和作品使用相同的 ID 及访问权限。

| 网页操作                               | Skill 命令及参数                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 查公共库、个人和收藏工作流             | `workflows`，支持范围、分类、关键词、排序和分页                                                                          |
| 查看详情及指定版本                     | `call workflow.get <工作流ID>`，可加 `--query version_id=…`                                                              |
| 查看可切换的版本                       | `call workflow.versions <工作流ID>`                                                                                      |
| 导入 ComfyUI JSON                      | `call workflow.import --body <信息JSON> --graph-file <工作流JSON>`                                                       |
| 改名、调整分类、更新工作流             | `call workflow.update <工作流ID> --body <信息JSON>`，更新工作流图时用 `--graph-file <工作流JSON>`                        |
| 收藏、取消收藏、查看收藏 ID            | `call workflow.favorite <工作流ID>`、`call workflow.unfavorite <工作流ID>`、`call workspace.favorites`                   |
| 分享链接和下载工作流 JSON              | `workflow-link <工作流ID>`、`call workflow.download <工作流ID> --out <JSON文件>`，下载可指定版本                         |
| 编辑参数名称、帮助、布局、控件和默认值 | `call workflow.set-layout <工作流ID> <版本ID> --body <文件>`                                                             |
| 发布工作流                             | `call workflow.publish <工作流ID>`                                                                                       |
| 指定工作流封面                         | `call workflow.set-cover <工作流ID> --body <文件>`，传 `workId`、`artifactId` 或图片 `assetId`，视频画面可带 `frameMs`。 |
| 删除工作流                             | `call workflow.delete <工作流ID>`                                                                                        |

`call workflow.graph <工作流ID>` 直接读取原生图，`call workflow.download` 保存原始文件。官方模型表单可用 `form <工作流ID> --service` 读取，对应 `call workflow.service-inputs <工作流ID>`。取封面时按返回的缩略图地址使用 `call workflow.cover-thumbnail <工作流ID> <摘要> --out <文件>`。

`--graph-file` 读取 ComfyUI 导出的原生 JSON 文本，保留大整数种子等原始值。导入时 `--body` 提供 `name` 和可选的 `category`，默认分类为 `image`。只更新工作流图时可省略 `--body`。如果请求文件已包含 `graph` 对象或 JSON 字符串，单独使用 `--body` 即可。可用 `call workflow.download <工作流ID> --query version_id=<版本ID> --out <新文件.json>` 取回所选版本的原生 JSON。

媒体分类可用 `image`、`image_tool`、`video`、`video_tool`、`audio`、`3d`、`vector` 和 `llm`。官方专题分组使用 `node_basics`、`product_ads`、`character_fashion` 和 `brand_design`。官方模板使用 `import-template <templates/index.json> <模板ID> <API JSON文件>`，按索引分组带入分类。对已有工作流可用 `classify-template <templates/index.json> <模板ID> <工作流ID>` 核对及更新分类。

编辑 `graph` 会产生新版本。`workflow-link` 在团队空间可加 `--workspace-team`，在已授权的个人空间可加 `--workspace-owner`。链接使用服务端返回的 `sharePath`，私有链接携带空间和版本，打开时检查登录账号的权限。发布会公开工作流的最新版本，发布前需要这个版本有成功执行。封面可选本空间同一工作流的作品或成功成品，也可选本空间的图片素材。私有成品提供封面缩略图，原件沿用原有权限。删除工作流会归档记录，历史任务和结果仍可查看。

导入响应的 `format` 为 `api` 时可读取生成表单，为 `ui` 时保存编辑器图。Skill 对编辑器图在标准错误流提示导出 API JSON，标准输出仍可作为 JSON 读取。

修改参数布局时，先用 `form` 读取该版本和工作机的 `parameterLayout`、`parameterControls` 及 `originalDefaults`。写入 `{"machineId":"工作机 ID","parameterLayout":[…]}`。每项有 `fieldId`、`section` 和可选的 `displayName`、`help`、`control`、`defaultValue`、`showWhen`、`promptReferencePatterns`。数组顺序就是区内顺序，区为 `default`、`advanced`、`hidden`。提交完整布局，沿用的配置须从当前布局带入。省略控件、默认值、显示条件或引用格式会清除该项的相应配置。撤销作者默认值可以将相应字段的 `defaultValue` 设为 `null`，并沿用 `originalDefaults`。操作后重新读取表单。

`showWhen` 的通用示例为 `{"fieldId":"控制字段 ID","value":"自定义"}`。控制字段可为选项、开关或数值字段。`negate: true` 表示控制字段值不同时显示。条件未满足时任务使用字段默认值。将 `showWhen` 设为 `null` 可清除条件。

### 配置提示词素材引用

1. 按实际模型的模板或节点说明确认正文的写法。需要保留现有参数的升级，从来源版本下载原生 API JSON，再用 `workflow.update --graph-file` 或 `team.update-workflow --graph-file` 在同一工作流上创建草稿。保存响应中的新 `versionId`，从来源布局带入需要保留的字段配置，并用新表单核对字段 ID。
2. 用 `form <工作流ID> <工作机ID> --version <版本ID>` 定位用户实际填写的文本字段。该字段的布局项用 `promptReferencePatterns` 保存映射。编号组的键取该 `referenceGroups` 项的 `fieldIds[0]`，值填写模型的模板，例如 `<image{n}>` 或 `<ref_image_{n0}>`。独立上传字段的键取 `fields` 里的对应 `id`，值填写模型使用的称呼，例如 `the first frame`。由连线或时间字段决定用途的素材可沿用预览。
3. 保存该提示词仍需使用的完整映射。用 `call workflow.set-layout <工作流ID> <版本ID> --body <文件>` 提交完整布局。团队读取表单加 `--workspace-team <团队ID>`，保存布局加 `--query workspace_team=<团队ID>`。

   首次显式设置映射时，从表单的 `promptReferences` 带入需要保留的自动规则。以 `fieldIds[0]` 为键，独立字段沿用 `literal`。编号组在 `prefix` 和 `suffix` 之间填 `{n}`，`startIndex` 为 `0` 时用 `{n0}`。空字典关闭该文本字段的自动规则。

4. 用同一版本和工作机重新读取表单，核对 `promptReferences` 的 `promptFieldId`、`fieldIds` 及 `literal` 或编号格式。网页验收用实际素材在「展开编辑」中点选 `@`，检查光标位置、高亮名称及「实际提示词」。

### 团队工作流

- 用 `workflows --scope mine --workspace-team <团队ID>` 查团队工作流。相应的详情、版本、图文件和资产库读取操作使用 `--query workspace_team=<团队ID>`。用 `call team.import-workflow <团队ID> --body <信息JSON> --graph-file <工作流JSON>` 导入，用 `call team.update-workflow <团队ID> <工作流ID> --graph-file <工作流JSON>` 更新图。用 `call team.copy-workflow <团队ID> <个人工作流ID>` 复制本人工作流，可用 `--query version_id=…` 选择版本。
- 编辑者及以上用 `call team.favorite <团队ID> <工作流ID>` 收藏公开工作流，`call team.unfavorite` 用相同参数取消。用 `workflows --scope favorites --workspace-team <团队ID>` 查看团队收藏。用 `call team.set-workflow-cover <团队ID> <工作流ID> --body <文件>` 设置封面，请求字段同个人空间。

## 提示词库

- `call prompt.list --query source=official` 查询官方预设。`source` 可选 `mine`（默认，当前个人或团队预设）、`official`、`recent`、`favorites`。用 `search` 搜索名称、分类和正文，用 `category` 筛选分类。团队操作均加 `--query workspace_team=<团队ID>`。个人空间的只读共享不包括提示词库。
- `call prompt.create --body <文件>` 保存 `{"name":"窗边","category":"摄影","content":"{{人物}}看向窗外"}`。`call prompt.update <预设ID> --body <文件>` 提交修改后的完整内容，省略分类会清空分类。只保存纯文本，把素材引用改为待填变量。官方预设可另存为新预设。团队预设对成员可见，编辑者及以上可新增和修改，`call prompt.delete <预设ID>` 在团队中需要管理员或所有者权限。
- `call prompt.favorite <预设ID> --body <文件>` 传 `{"favorite":true}` 收藏，传 `{"favorite":false}` 取消。收藏和最近使用按账号和空间分别记录。
- 复现提示词库的组合操作时，按选定顺序换行拼接，统一填写同名 `{{变量}}`，未填的保留原文。独立候选或不同字段可以分开使用。按用户要求插入、追加或替换，也可用 `tv.save` 添加文本节点。使用成功后才用 `call prompt.use --body <文件>` 一次记录 `{"ids":["<预设ID>"]}`，每次 1 至 24 条。仅浏览不记录，使用预设不触发生成。
