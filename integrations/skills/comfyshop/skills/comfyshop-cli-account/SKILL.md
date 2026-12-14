---
name: comfyshop-cli-account
description: 通过 ComfyShop 命令行查询站点、管理账号资料与安全、共享个人空间、管理团队成员、权限和项目。
---

# 账号、空间与项目

命令沿用[主技能的命令行约定](../../SKILL.md#命令行约定)。

用 `call platform.health` 检查服务连通性，用 `call platform.presentation` 读取当前语言和站点语言菜单。

## 个人资料

- `account` 查看当前账号的昵称和头像。`call account.nickname --body <JSON文件>` 保存 `nickname`，最长 32 个字符，使用 `null` 恢复显示账号名。
- `call account.avatar-upload --body <图片文件>` 上传或替换头像，支持 JPG、PNG 和 WebP，最大 5 MB。`call account.avatar-remove` 移除当前头像。
- `call author.get <账号名>` 读取有权限查看的作者资料。头像可通过返回的 `avatarUrl` 查看，或取其中的用户 ID 和版本，用 `call author.avatar <用户ID> <版本> --out <新文件.webp>` 下载。
- 维护账号使用 `call account.official-import-grants` 查看已获官方服务清单导入权限的账号。使用 `call account.set-official-import-grant <账号名> --body <JSON文件>` 管理授权。文件内容为 `{"granted":true}` 时授权，为 `{"granted":false}` 时撤销。获授权的账号可导入清单并更新自己名下的工作流。

### 账号安全

- 由用户在自己的终端处理含密码和邮件令牌的请求文件，避免在对话中展示或保存凭据。`call account.password` 需要 `currentPassword` 和 `newPassword`，修改会使其他会话失效并撤销个人工作机，ComfyUI 工作机需重新签发密钥，RunningHub 需重新添加连接。`call account.delete` 需要 `password`，注销不可恢复，执行前必须得到用户明确确认。
- `call account.email --body <文件>` 提交 `email` 和 `password`。新邮箱先显示为 `pendingEmail`，点击邮件链接或用 `call account.email-confirm --body <文件>` 提交 `token` 后才生效。
- 找回密码时先用 `call account.password-reset --body <文件>` 提交 `email`，再用 `call account.password-reset-confirm --body <文件>` 提交邮件的 `token` 和新 `password`。确认邮箱和两步找回均可在未登录时执行，成功后用新密码登录。

## 共享个人空间

- `call workspace.shares --query direction=sent` 列出有权查看当前账号空间的人。`call workspace.grant <账号名>` 授予整个「我的」的只读访问权限。`call workspace.revoke <受邀人ID>` 撤销。
- `call workspace.shares --query direction=received` 列出他人共享给当前账号的空间。`call workspace.shared <空间所有者ID>` 核对访问权限。读取共享空间时，在 `workflows`、`progress` 或 `results` 中传入 `--workspace-owner <空间所有者ID>`。也可在 `operations` 列出的相应读取操作中传入 `--query workspace_owner=<空间所有者ID>`。
- `call workspace.search --query search=<关键词>` 搜索账号可读取的空间及公开内容。每条结果的 `source` 提供出处，继续翻页时传入 `--query cursor=<nextCursor>`。

## 团队空间

- `call team.list` 查当前账号可用的团队。`call team.create --body <JSON文件>` 创建团队，请求体含 `name`。`call team.members <团队ID>` 列出账号和角色。
- 管理员和所有者可用 `call team.rename <团队ID> --body <JSON文件>` 修改 `name`，用 `call team.avatar-upload <团队ID> --body <图片文件>` 上传头像，或用 `call team.avatar-remove <团队ID>` 移除头像。团队成员可从 `call team.get <团队ID>` 取得 `avatarUrl`，用 `call team.avatar <团队ID> <版本> --out <新文件.webp>` 下载。
- 管理员和所有者可用 `call team.set-profile-visibility <团队ID> --body <JSON文件>` 设置布尔字段 `public`。团队开启且有公开内容时，`call team.public-profile <团队ID>` 可读取公开主页资料。用 `call work.list --query public_team_id=<团队ID>` 查看团队主页中的作品。用 `workflows --public-team-id <团队ID>` 查看公开工作流。
- `call team.set-member <团队ID> <账号名> --body <JSON文件>` 添加成员或更改角色，请求体的 `role` 可为 `reader`、`editor` 或 `manager`，具体取决于当前账号权限。`call team.remove-member <团队ID> <成员ID>` 移除成员或退出团队。所有者可用 `call team.transfer <团队ID> <成员ID>` 转让所有权，或用 `call team.archive <团队ID>` 归档。
- 归档前需先处理排队或执行中的任务。所有者可用 `call team.archived` 查看自己拥有的归档团队，用 `call team.restore <团队ID>` 恢复原团队。此前已发布的工作流和作品会重新公开。
- 管理员和所有者用 `call team.events <团队ID>` 查看实际操作者和操作记录，可按 `actor`、`category`、`created_from` 和 `created_before` 筛选。

## 项目

- `call project.list` 和 `call project.get <项目ID>` 读取当前空间的项目。列表默认读取进行中的项目，使用 `--query archived=true` 查看归档项目。读取团队或个人共享项目时分别传 `--query workspace_team=<团队ID>` 或 `--query workspace_owner=<空间所有者ID>`。
- `call project.create --body <JSON文件>` 创建项目，请求带 `name` 和可选的 `description`。`call project.link-material <项目ID> <workflows或assets> <记录ID>` 关联现有资料，`call project.unlink-material` 用相同的位置参数移出。操作团队项目时带 `--query workspace_team=<团队ID>`。
- `call project.update <项目ID> --body <JSON文件>` 保存进行中项目的 `name` 和 `description`。`call project.archive <项目ID> --body <JSON文件>` 使用 `{"archived": true}` 归档，使用 `{"archived": false}` 恢复。用 `call project.delete <项目ID>` 删除，用 `call project.restore <项目ID>` 撤销删除。归档和删除保留原空间中的工作流、素材、任务、结果和作品。团队的归档、删除及恢复由管理员和所有者操作。
- `call task.change-project <任务ID> --body <JSON文件>` 的 `projectId` 接收同空间的项目 ID 或 `null`，整批结果和关联的作品随任务移动。查询项目工作流用 `workflows --scope mine --project-id <项目ID>`。其他列表按 `operations` 支持的范围带 `--query project_id=<项目ID>`，作品另加 `--query scope=mine`。
- 生成时可在提交计划中填写当前空间的 `projectId`。同一空间的重跑接口会返回仍在进行中的来源项目，按用户指定的归属填写。
