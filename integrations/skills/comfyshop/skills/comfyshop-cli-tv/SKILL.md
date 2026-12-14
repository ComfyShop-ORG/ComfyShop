---
name: comfyshop-cli-tv
description: 通过 ComfyShop 命令行管理 TV 画布、保存节点与连线、绑定素材、批量生成和展开多结果。
---

# TV 画布操作

命令沿用[主技能的命令行约定](../../SKILL.md#命令行约定)。

## 读取与保存画布

团队成员可以读取画布。创建、保存、展开结果和提交生成需要编辑者或更高权限。表单和生成使用同一空间的工作流版本与工作机。

- `call tv.default-workflows` 读取本人或当前团队的 TV 默认工作流。`call tv.set-default-workflow <类型> --body <JSON文件>` 指定默认版本，类型可用 `text`、`image`、`video`、`audio`。请求体的 `selection` 含 `workflowId` 和 `versionId`，传 `{"selection": null}` 可清除该类型的默认项。团队成员可读取，所有者和管理员可修改，两条命令均用 `--query workspace_team=<团队ID>` 指定团队。
- `call tv.list` 浏览当前空间的 TV。可用 `--query search=<名称>` 搜索，用 `--query archived=true` 查看已归档的 TV。`call tv.get <TV ID>` 读取画布、任务和成品。团队操作传 `--query workspace_team=<团队ID>`。读取获准查看的个人空间时传 `--query workspace_owner=<空间所有者ID>`。
- `call tv.create --body <JSON文件>` 创建画布，请求含 `name` 和可选的 `description`。`call tv.save <TV ID> --body <JSON文件>` 提交当前 `revision`、`name`、`description` 和 `graph`。简介为空时传空字符串。可从 `tv.get` 读取当前画布及修订号。网格和节点标题等显示偏好由浏览器按 TV 保存。
- `call tv.save-viewport <TV ID> --body <JSON文件>` 保存视口。请求含当前 `revision` 和 `viewport`，视口含 `x`、`y` 和 `zoom`。后续保存使用响应返回的 `revision`。
- 命名视图随 `tv.save` 写入 `graph.savedViews`，每项为 `id`、`name`、视野中心的画布坐标 `x`、`y` 和 `zoom`。修改前用 `tv.get` 读取最新画布，只改目标字段，完整提交 `nodes`、`edges`、`viewport`、`savedViews` 和 `dismissed`。顺序预览节点须包含 `sequenceClips`，未剪辑时传 `null`。调序、分割和裁切修改片段列表，保留原连线。删除活动节点会触发任务取消。
- 从 `asset.list`、`work.list` 和 `execution.list` 找资源。本空间的图片、视频和音频成品可用 `call artifact.use-as-input <成品ID>` 获取素材，文本成品通过 `download` 读取正文。新节点用小写 UUID 作 `id`，填写 `x`、`y` 和 `kind`。文本节点用 `text` 保存正文，图片、视频和音频节点用 `assetId` 引用当前空间素材。3D 素材仅供预览。
- `call tv.archive <TV ID> --body <JSON文件>` 使用 `{"archived": true}` 归档，使用 `{"archived": false}` 恢复。用 `call tv.delete <TV ID>` 删除，用 `call tv.restore <TV ID>` 撤销删除。团队的归档、删除和恢复由管理员和所有者操作。

## 绑定与生成

- 用目标节点的工作流版本和工作机读取 `form`。动态参考组按[素材绑定顺序](../comfyshop-cli-generation/SKILL.md#动态参考素材)选择 `fieldIds`。将素材节点连到生成节点，在生成节点的 `workflow.bindings` 中用字段 ID 对应连线 ID，再保存画布。
- 提示词中的 `@[素材名]` 写入 `workflow.values[提示词字段ID]`。在 `workflow.promptReferences[提示词字段ID]` 中，将素材名指向 `workflow.bindings` 里该素材字段使用的连线 ID。保存后用 `tv.get` 核对连线和引用。
- `call tv.generate <TV ID> <节点ID> --body <JSON文件>` 使用保存后的 `revision`、表单 `schemaHash` 对应的 `inputSchemaHash` 和唯一 `requestKey`。个人或团队工作机填写读取表单时选用的 `machineId`。参数和素材从保存的画布读取。生成完成后在 `tv.get` 的 `outputs` 中按任务和节点核对成品。
- 提交角色造型室的「整套角色」时，给 `tv.generate` 的请求体加上 `"resultGroup": "角色造型室"`。用 `tv.get` 按原目标的 `resultVersions` 核对任务和实际成品数量，用 `resultArtifactId` 定位画布上的图片。解组不会改变产出数量，无需重复导入。补拍和单图生成省略该字段。
- 响应不确定时，先用 `call tv.run <TV ID> <节点ID> <原请求键>` 查询受理情况。返回任务时沿用其 ID 和实际状态。返回 `null` 表示尚未查到该键，核对原目标、输入、工作机、费用和授权仍有效后才可用原键重试。查询失败或冲突时保留原键，先查明原因。

### 文本连到图片节点

以下是空画布绑定官方文生图工作流的 `graph` 示例。节点和连线各用一个新 UUID，替换所有对应占位符。工作流、版本和提示词字段取自所选工作流及表单。已有画布只合入新增节点和连线，保留其他内容。仅保存绑定时不调用 `tv.generate`。

```json
{
  "nodes": [
    { "id": "<文本ID>", "kind": "text", "x": 0, "y": 0, "text": "雨后的街道" },
    {
      "id": "<图片ID>",
      "kind": "image",
      "x": 480,
      "y": 0,
      "workflow": {
        "workflowId": "<工作流ID>",
        "versionId": "<版本ID>",
        "bindings": { "<提示词字段ID>": "<连线ID>" }
      }
    }
  ],
  "edges": [{ "id": "<连线ID>", "source": "<文本ID>", "target": "<图片ID>" }],
  "viewport": { "x": 0, "y": 0, "zoom": 1 },
  "savedViews": [],
  "dismissed": []
}
```

### 批量操作

- `tv.generate` 的一次请求对应一个已配置的目标节点。限于用户授权的范围，按实际依赖和用户指定的次序组织批量提交。需要复现界面的批量操作时可按画布顺序处理独立项。跳过排队或运行中的节点。每个节点使用自己的表单、工作机和独立的 `requestKey`，读取提交时的上游结果。需要上游新结果时先等该任务成功并核对当前选中项。
- 保留每项的请求键和已受理任务 ID。续做时逐项用 `tv.run` 核对。明确失败且需修改参数时，仅为获准重跑的节点换新键。用户停止批次后不再提交。
- 批量入库或下载按当前选中的素材 ID 或成品 ID 去重。分别用 `asset.save-to-library`、`artifact.save-to-library` 入库，用 `asset.download`、`download` 取原件。文本节点按节点单独保存为 UTF-8 TXT。

### TV 多结果

- `call workflow.tv-result-layout <工作流ID> <版本ID>` 查看当前版本的 `layout`、输出节点及槽位 `outputNodes`、行列字段 `dimensionFields`。用 `call workflow.set-tv-result-layout <工作流ID> <版本ID> --body <文件>` 保存。顺序排列传 `{"layout":{"mode":"sequence"}}`，宫格传 `{"layout":{"mode":"grid","rowsFieldId":"<行字段ID>","columnsFieldId":"<列字段ID>"}}`。可在布局中指定 `outputNodeId` 和该节点的 `outputSlot`，清除传 `{"layout":null}`。新提交使用保存时的布局，已提交任务保留当时的配置。
- 用 `tv.get` 读取 `outputs[节点ID]`。选择主结果时把成品 ID 写入对应节点的 `activeOutput`，沿用完整画布调用 `tv.save`。只有当前结果带 `expandable: true` 时才用 `call tv.expand-results <TV ID> <节点ID> --body <文件>` 展开，传最新的 `revision` 和当前成品的 `artifactId`。后续编辑沿用返回的画布和修订号，遇到冲突先重新读取。
