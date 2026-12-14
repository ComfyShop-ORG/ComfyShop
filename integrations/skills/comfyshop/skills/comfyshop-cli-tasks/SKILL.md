---
name: comfyshop-cli-tasks
description: 通过 ComfyShop 命令行查进度、补跑执行、管理任务和结果，上传或下载素材、入库及发布作品。
---

# 任务、素材与作品

命令沿用[主技能的命令行约定](../../SKILL.md#命令行约定)。

## 任务、执行和素材

用 `call task.change-machine <任务ID> --body <文件>` 为排队中、尚未领取的 ComfyUI 任务指定另一台自有在线 ComfyUI 工作机，请求体为 `{"machineId":"目标工作机 ID"}`。目标校验通过后，任务进入目标队尾。任务进度中的 `queueAhead` 是前方还未领取的平台任务数。

用 `progress <任务ID>` 查看各次执行的恢复状态。补跑可重试的执行时，调用 `call task.retry-executions <任务ID> --body <文件>`，传入从 0 开始的 `executionIndices` 和新的 `idempotencyKey`。ComfyUI 任务另传 `machineId`。官方和 RunningHub 任务另传 `"service": true`，RunningHub 沿用原连接及其凭据版本。平台复用所选执行的参数与种子。同一次补跑如果响应不确定，原样重试。

| 网页操作                         | Skill 命令及参数                                                                                                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 查看任务历史、活动任务和详情     | `call task.list`、`call task.activity`、`call task.get <任务ID>`                                                                                                                  |
| 查看进度和来源参数               | `progress <任务ID>`、`call task.inputs <任务ID>`                                                                                                                                  |
| 下载任务版本的工作流             | `call task.graph <任务ID> --out <JSON文件>`                                                                                                                                       |
| 取消排队任务、删除已结束记录     | `call task.cancel <任务ID>`、`call task.delete <任务ID>`                                                                                                                          |
| 查看结果和单次执行实际参数       | `results <任务ID>`、`call execution.list`、`call execution.get <执行ID>`                                                                                                          |
| 查看成品、下载预览或原件         | `call artifact.list`、`call artifact.thumbnail <成品ID> --out <文件>`、`call artifact.video-preview <成品ID> --query size=768 --out <文件>`、`download <成品ID> <文件>`           |
| 指定结果分组封面                 | `call execution.set-cover <执行ID> --body <文件>`，用 `artifactId` 选择本次的成品图或视频，用 `assetId` 选择已上传的图片，传 `{}` 恢复默认。视频可用 `frameMs` 选画面，单位毫秒。 |
| 删除单个成品或整组结果           | `call artifact.delete <成品ID>`、`call execution.delete-artifacts <执行ID>`                                                                                                       |
| 查看、下载、清理未使用的私有素材 | `call asset.get <素材ID>`、`call asset.download <素材ID> --out <文件>`、`call asset.delete <素材ID>`                                                                              |

可用 `--query workflow_id=…`、`--query task_id=…` 或 `--query execution_id=…` 缩小相应列表。`call execution.list`、`call task.list` 和 `call task.activity` 支持用 `--query version_id=…` 按版本筛选。任务列表还可用 `--query state=active`（排队或执行中）、`succeeded`、`failed`、`cancelled` 按状态筛选。媒体响应中的文件和预览地址用于打开对应内容，私有内容沿用账号权限。已被任务引用的素材和已被作品引用的成品由服务端保护。取消任务、删除任务记录、删除成品是独立操作。误删后可用 `call workflow.restore`、`call task.restore`、`call work.restore`、`call artifact.restore` 加对应 ID 撤销删除，`call execution.restore-artifacts <执行ID>` 撤销最近一次整组删除，`call task.resume <任务ID>` 让未开始执行就取消的任务回到队列。

用 `call artifact.cover-frame <成品ID> <毫秒数> --out <文件>` 保存已选定的视频封面帧。用 `call artifact.waveform <成品ID>` 或 `call asset.waveform <素材ID>` 读取音频波形。峰值按时间排列，范围为 0 至 100。

`call execution.list` 可用 `--query workflow_name=…` 按提交时的工作流名称搜索。用 `--query created_from=…` 和 `--query created_before=…` 按执行创建时间筛选，单位为 Unix 毫秒。起点包含在范围内，终点为排他边界。

## 资产库

- `call asset.usage` 查看当前空间的已用、剩余和总容量，单位为字节。`call asset.thumbnail <素材ID> --out <文件>` 下载预览图。
- `call workflow.image-tools` 查看图片编辑的 Qwen 局部重绘与扩图版本。按返回的 `workflowId`、`versionId` 和 `worker` 读表单，原图绑定到 `sourceFieldId`，局部重绘的同尺寸遮罩绑定到 `maskFieldId`。扩图的四边字段取自 `outpaint`，按字段 ID 从 `outpaint.defaults` 读取初始边距。提交时遵守工作机步长，至少扩展一边。裁剪和图层合成由网页编辑器处理。需要转换输入格式时用 `call asset.encoded-image <素材ID> --query content_type=image/jpeg --out <新文件.jpg>`，按目标字段支持的格式取文件并重新上传，原素材保留。
- 用 `upload <素材文件>` 上传工作流输入，团队加 `--workspace-team <团队ID>`。默认在实际绑定素材的任务入队后入库。仅用于封面等临时用途时加 `--no-save-on-submit`，不会移除已入库的素材。
- 使用 `upload <素材文件> --save-to-library` 立即入库，UTF-8 文本请使用 `.txt` 文件和此选项。已有私有素材使用 `call asset.save-to-library <素材ID>`。可作为输入的生成成品使用 `call artifact.save-to-library <成品ID>`。
- 使用 `call asset.list` 查看当前空间保存的素材。可用 `--query search=…` 搜索文件名，或用 `--query kind=image`、`video`、`audio`、`3d` 或 `text` 筛选类型。按工作流允许的 MIME 筛选时，可重复传入 `--query content_types=…`。使用返回的素材 ID 填写生成输入的 `assetId`。
- 使用 `call asset.remove-from-library <素材ID>` 移出资产库。已有任务引用的素材按任务的保留规则管理。没有任务引用的素材记录会被删除。
- 直接用 `call team.upload-asset <团队ID> <新素材UUID> --query filename=<文件名> --body <素材文件>` 时默认立即入库，临时上传加 `--query save_to_library=false`。用 `call team.copy-asset <团队ID> <个人素材ID>` 复制本人素材。

## 作品

- 用 `call work.list --query scope=public` 或 `--query scope=mine` 查作品，可加 `--query workflow_id=…` 和 `--query version_id=…`。加 `--query current_version_only=true` 可查当前发布版本的作品和从草稿单独公开的成品。用 `call work.get <作品ID>` 查详情，用 `call work.artifacts <作品ID>` 获取所选成品，用 `call work.inputs <作品ID>` 读取公开的输入字段和参考素材地址。
- 用 `call work.asset-download <作品ID> <素材ID> --out <文件>` 保存作品公开的参考素材，或用 `call work.asset-thumbnail <作品ID> <素材ID> --out <文件>` 保存图像或视频的缩略图。
- 发布使用 `call work.publish --body <文件>`。写入稳定的 UUID `id`、`executionId`、`title` 和 `artifactIds`。用 `coverArtifactId` 选择同次执行的图片，或用已选中公开的视频作为封面。视频可通过 `coverFrameMs` 指定画面，单位毫秒。按确认的范围传 `shareParameters: true` 公开标量参数，或传 `shareAssets: true` 公开这次的参数与参考文件。省略两者时按 API 默认范围公开成品及已选的封面。响应不确定时复用同一个 UUID 和请求体。
- 来源版本为草稿时，省略 `shareParameters` 和 `shareAssets` 即可单独公开选定成品。分享参数或参考素材需要公开本次使用的工作流版本。工作流发布沿用单独的授权与发布流程。
- 全部成品都是文本，或所选成品含有音频或 3D 模型时，可以省略封面。独立封面可通过 `coverAssetId` 指定已上传的图片，或通过 `executionCoverSha256` 继承发布预览时的独立结果封面。后者取自结果的 `coverImage.sha256`，结果封面变更时需重新确认。
- 有 `coverImage` 时用它预览独立封面。播放、查看和下载原件时，使用 `work.artifacts` 返回的实际成品。仅用于封面的成品图通过作品的缩略图地址展示。
- `call work.set-cover <作品ID> --body <文件>` 更换已发布作品的封面，支持 `artifactId`、`assetId` 和恢复默认的 `{}`。独立封面的缩略图可用 `call execution.cover-thumbnail <执行ID> <摘要> --out <文件>` 或 `call work.cover-thumbnail <作品ID> <摘要> --out <文件>` 保存。
- 取消公开用 `call work.unpublish <作品ID>`，删除作品记录用 `call work.delete <作品ID>`。重跑见[生成与重跑](../comfyshop-cli-generation/SKILL.md)。
