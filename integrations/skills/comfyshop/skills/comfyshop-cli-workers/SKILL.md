---
name: comfyshop-cli-workers
description: 通过 ComfyShop 命令行接入和管理个人或团队的 ComfyUI 工作机与云端连接，处理密钥、接单和更新。
---

# 工作机与云端连接

命令沿用[主技能的命令行约定](../../SKILL.md#命令行约定)。

## 工作机

团队中查询、新增和重置密钥分别用 `machines`、`machine-create`、`machine-rotate` 加 `--workspace-team <团队ID>`。其他 `call machine.*` 操作加 `--query workspace_team=<团队ID>`。团队成员可查看，管理员和所有者可管理。

- `machines` 的 `runtime.version` 是工作机上报的运行版本。用户要求更新某台工作机时，确认该机的 `updateAvailable`，运行 `call machine.update <工作机ID>`。工作机在本次任务交付后获取当时的最新签名包。用 `machines` 查看等待、更新和失败状态。
- `machines` 显示默认工作机、连接状态和密钥前缀。添加时使用 `machine-create <名称> --out <新的 worker.json 路径>`。重置密钥使用 `machine-rotate <工作机ID> --out <新的 worker.json 路径>`。`worker-bundle <目标ZIP>` 可下载工作机启动包，包内已写入平台地址，解压后运行即可申请接入。
- 新配置写入仓库外的用户私有目录。配置默认使用当前平台地址以及 `http://127.0.0.1:8188` 的 ComfyUI 地址。工作机需要其他地址时使用 `--platform-url` 与 `--comfy-url`。把配置与启动包交给用户在工作机上运行。通过 `machines` 查看实际连接结果。
- 没有密钥的工作机启动后会显示接入代码。用 `call machine.link <代码>` 查看申请，结果里有申请时间、来源地址和 `sameNetwork`（IPv4 比较地址，IPv6 比较 /64 网段，无从比较时为 `null`）。申请状态为 `pending` 时，向用户说明这些信息并核对是用户自己启动的工作机。新增工作机用 `{"name":"名称"}`，重装后重新连接用 `{"machineId":"工作机ID"}`。重新连接前用 `machines` 核对目标属于当前空间，且未撤销、离线、空闲。把请求体写入 JSON 文件，再用 `call machine.link-approve <代码> --body <文件>` 确认接入。`approved` 表示等待工作机领取密钥，`linked` 表示密钥已发放。重新连接会换发密钥，原工作机的排队任务会继续等待。
- 用 `call machine.set-default <工作机ID>` 更改默认设置。用 `call machine.revoke <工作机ID>` 撤销。重置或撤销会使原密钥失效并终止该机执行中的任务；重置后排队任务继续等待这台工作机，撤销会同时结束排队任务。操作前核对目标。若连接中断造成结果不确定，先查看工作机状态与配置文件，避免重复签发。
- 用 `call machine.delete <工作机ID>` 从列表移除已撤销的工作机。历史任务保留工作机名称。
- 用 `call machine.get <工作机ID>` 查看运行版本、最近联络时间、更新状态、当前任务和排队数。用 `call machine.rename <工作机ID> --body <文件>` 保存包含 `name` 的 JSON，更新平台显示名。
- 用 `call machine.pause <工作机ID> --body <文件>` 设置 ComfyUI 工作机的接单状态。JSON 中的 `{"paused":true}` 暂停接单，`{"paused":false}` 恢复接单。已经领取的任务继续执行并回传，排队任务等恢复后领取。

## 云端工作机

`machines` 返回当前空间的工作机和可添加的连接类型。`call machine.add-connection --body <文件>` 接收 `kind`、`scope`、`name` 和 `apiKey`。用 `call machine.update-connection <工作机ID> --body <文件>` 提交相同字段以更换 API Key，沿用原来的 `kind` 和 `scope`。新任务使用新 Key，已有任务要使用新 Key 需重新提交。将含 Key 的请求文件保存在用户的私有目录。用 `call workflow.import-reference --body <文件>` 提交 `machineId` 和 `reference`，其中 `reference` 为云端工作流链接或 ID。返回版本的 `worker.kind` 和 `worker.scope` 决定可用连接。生成时沿用 `form` 和 `submit`，两次请求使用当前空间的同一台工作机。
