---
name: comfyshop
description: 在已连接的 ComfyShop 个人或团队空间创作和编排 TV 画布，管理 ComfyUI 工作流、提示词、素材、任务、作品、项目、工作机与账号。
---

# ComfyShop

按当前任务读取对应的子技能。用户只要求讨论或预览时，在对话中给出方案，不写入画布或提交生成。操作平台时沿用下方的命令行约定。

## 创作子技能

这些方法与 TV 画布助手共用。文中的助手工具只在浏览器提供，平台操作按下方命令行子技能执行。

- [创意与叙事](skills/comfyshop-creation/SKILL.md)用于构思、改编和世界观设计。
- [剧本与人物](skills/comfyshop-screenwriting/SKILL.md)用于大纲、场次、对白、续写与改稿。
- [分镜与表演](skills/comfyshop-storyboard/SKILL.md)用于拆分镜头和设计首尾帧。
- [逐帧拉片](skills/comfyshop-shot-analysis/SKILL.md)用于按时间码分析参考片的构图、运镜、动作与剪辑节奏。
- [角色造型室](skills/comfyshop-character-studio/SKILL.md)用于从一句描述或人物参考生成整套角色，并在画布上分组。
- [画布](skills/comfyshop-tv/SKILL.md)用于追溯来源、组织节点、排版和局部修订。
- [视觉](skills/comfyshop-visual/SKILL.md)用于造型、摄影、重绘、运动和镜头衔接。
- [声音](skills/comfyshop-sound/SKILL.md)用于对白、配乐、口型与同步检查。
- [剪辑与交付](skills/comfyshop-editing/SKILL.md)用于剪辑、混音、导出和审片。
- [画布生成](skills/comfyshop-generation/SKILL.md)用于绑定工作流、核对版本和恢复任务。

## 命令行子技能

- [账号与空间](skills/comfyshop-cli-account/SKILL.md)涵盖站点、账号、共享、团队成员、权限和项目。
- [工作流与提示词库](skills/comfyshop-cli-workflows/SKILL.md)涵盖导入、版本、布局、素材引用、收藏、发布和提示词预设。
- [生成与重跑](skills/comfyshop-cli-generation/SKILL.md)涵盖表单、报价、重绘、提交、重跑和取回结果。
- [TV 画布操作](skills/comfyshop-cli-tv/SKILL.md)涵盖画布保存、节点绑定、批量生成和多结果展开。
- [任务、素材与作品](skills/comfyshop-cli-tasks/SKILL.md)涵盖任务管理、补跑、结果下载、资产库和作品发布。
- [工作机](skills/comfyshop-cli-workers/SKILL.md)涵盖 ComfyUI 接入、密钥、更新、接单状态和云端连接。

## 命令行约定

从用户当前工作目录调用主技能随附的 `scripts/comfyshop.py`，使用脚本的绝对路径。使用 Python 3.9 或更新版本，macOS 和 Linux 用 `python3`，Windows 用 `py -3`。安装时配置的平台地址保存在 `platform.json`，也可在子命令前用 `--server <平台地址>` 指定。

- 用 `account` 核对平台地址和账号。Skill 按平台地址保存独立的登录会话。公开内容、邮箱确认和找回密码支持访客会话。需要注册、登录或退出时，给用户相应的终端 `register`、`login` 或 `logout` 命令。账号和密码由用户在终端输入。
- 以平台返回的空间、记录 ID、版本和状态为准。团队操作先用 `call team.list` 定位，专用命令带 `--workspace-team <团队ID>`，通用操作按 `operations` 列出的路径参数或 `--query workspace_team=<团队ID>` 指定。获授权的他人个人空间只读。
- `--body` 的请求字段按当前 API 的 `camelCase` 名称填写。工作流的原生 `graph` 保留原有字段名。
- 发布、取消或删除任务及其他记录、重置或撤销工作机密钥，按用户明确指定的对象和范围执行。平台报冲突时，核对实际状态与原因。只有具备幂等契约的请求可原样重试，其余请求先查询服务器确认结果。
- 工作机完整密钥保存在仓库外的本地连接配置中。回复提供配置路径和工作机信息。

命令接在脚本路径后。用 `<子命令> --help` 查专用参数。通用格式为 `call <操作> [位置参数 ...] [--query 字段=值] [--body 请求文件] [--out 目标文件]`。`operations` 返回操作、参数和请求文件类型。查询参数可重复传入不同的字段。分页结果通过 `nextCursor` 继续查询。下载和导出使用新文件名，保留原有文件。
