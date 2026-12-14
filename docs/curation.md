# 精选工作流与案例验收

从 [案例清单](../apps/desktop/starters/library.json) 选择一个创作任务。每个案例有一份中英文说明、一组可修改的 API 工作流、按输入节点编号排列的文件和实际结果。上游画布、授权、改编点与模型文件见 [来源表](../apps/desktop/starters/SOURCES.md)。

## 本地盘点

从仓库根目录执行。模板路径由已安装 ComfyUI 模板的 Python 环境读取，校验与打包使用 Python 3.12。以下示例使用默认回环端口 8188，输出保存在临时目录。节点目录可能包含私人文件名，勿直接上传。

```sh
work=$(mktemp -d)
templates=$(python -c 'import comfyui_workflow_templates_json as t; from pathlib import Path; print(Path(t.__file__).parent / "templates")')
curl --fail --silent --show-error http://127.0.0.1:8188/object_info > "$work/nodes.json"
uv run --no-project --python 3.12 tooling/curate.py discover "$templates" "$work/nodes.json" > "$work/inventory.json"
uv run --no-project --python 3.12 tooling/curate.py verify
uv run --no-project --python 3.12 tooling/curate.py export "$work/packs" > "$work/SHA256SUMS"
(cd "$work/packs" && shasum -a 256 -c ../SHA256SUMS)
```

`discover` 默认筛选 `username=ComfyUI`，可用 `--author` 单独盘点其他作者。它按原始字节去重，展开子图，标出模型声明、未解析图、可能的 API 节点和本机缺失节点。命名约定和节点元数据都可能漏报。导入前人工检查联网、费用、密钥、模型下载和文件访问。旧模型按实际质量、用途和成本评估，版本号不决定入选。

## 评测流程

1. 从公开社区提炼需求，另行取得可再分发素材。商品换底色可参考 [社区的轮廓保持问题](https://www.reddit.com/r/comfyui/comments/1ar3cqp/how_to_change_the_background_of_a_product_without/)。有明确来源的测试图优先选用 [The Met Open Access](https://www.metmuseum.org/hubs/open-access) 和 [scikit-image 数据集](https://scikit-image.org/docs/stable/api/skimage.data.html) 中授权允许的条目。逐项核对，不能以网页可见代替授权。
2. 保留上游图和许可，提交展开后的 API 图、参数、模型名及校验值。优先原生节点。用隔离工作机和实际账号导入，检查表单、缺失项、结果媒体、重试和权限。用 [现有 CLI](../integrations/skills/comfyshop/SKILL.md) 操作时也要走工作机和任务接口。记录 ComfyUI 版本、设备、输入、输出摘要、时长和失败原因。模型不齐时保留为候选。
3. 同一图覆盖不同主体和困难样本，重复同一组参数并留存反例。视觉评审比较轮廓、遮挡、颜色、文字与参考素材。视频至少检查首中尾帧和连播，音频试听并测峰值。测试方法可参考 [GenEval](https://github.com/djghosh13/geneval)、[ImgEdit](https://github.com/PKU-YuanGroup/ImgEdit)、[VBench](https://github.com/Vchitect/VBench)。这里未运行这些基准，不给出相应排名。
4. AI 可协助生成场景矩阵、整理参数、指出差异、起草双语案例和演示分镜。由维护者审阅许可、重复结果和视觉表现。评分文件以候选 ID 为键，各维度给 0 到 5 分，`uv run --no-project --python 3.12 tooling/curate.py score reviews.json` 输出百分制参考分。缺失评审维度会报错，分数不会自动发布案例。
5. 草拟图像、视频、音频各自的验收条件。重要反例可复现、首个样例可重跑、授权清楚、无密钥和本机路径后，更新同一份清单及其摘要。再次执行 `verify`，检查客户端、网站和导出包。

```json
{
  "example-only": {
    "quality": 4,
    "fidelity": 4,
    "stability": 4,
    "diversity": 4,
    "efficiency": 4,
    "ease": 4
  }
}
```

评分权重依次为最终质量 30%、参考遵循 20%、稳定性 15%、适用范围 15%、效率 10%、易用性 10%。以上为格式示例。

## 第 1 版选片记录

模板 JSON 0.1.159 与 ComfyUI 0.46.0 CPU 原生节点环境下，署名 ComfyUI 的 704 个图中，419 个标记为可能调用 API，256 个未被标记且节点齐全。节点齐全仅是预筛条件。案例集包含 7 个上游改编图、5 个项目自编图。对比不同机器时以实际运行结果为准。

| 样本                     | 验收观察                                                         | 取舍与复现方法                                                                              |
| ------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 水瓶、网面音箱、细颈花瓶 | 原透明区域显示暖灰色，轮廓、网孔和高光保留                       | 保留三组。另用不透明图片可观察底色被完全遮住的限制                                          |
| 两组角色的表情           | 拼图顺序稳定，短片为 576 × 576、4 秒，放大测试从 128 到 512 像素 | 仅用短片验证放大。三帧不足以推断长片时序一致性                                              |
| 人像与风景叠加           | 城市天际线保留五官。花瓣遮住眼睛                                 | 保留水城。反例用 `mei-smile.webp` 和 `met-436528.jpg` 运行 `blend`，叠加强度 0.55           |
| 轮廓与限色               | 版画的细线和浪尖适合限色，提取全图轮廓时线条过密                 | 保留限色和人像轮廓。反例用 `met-45434.jpg` 运行 `print`，阈值 0.23 和 0.54                  |
| 单图深度                 | 杯沿与托盘分层可辨，水城的天空和水面被误判                       | 保留实物与人像。反例用 `met-437853.jpg`，选择 v2_style 并关闭天空裁剪。不得用作真实距离测量 |
| 抠图与音效               | 两组人像保留透明通道，两段合成音均可导出 MP3                     | 边缘仍需放大复核。保留音频原件，避免重复有损编码                                            |

## 内容回归与人工评审

先按[实机复跑指南](showcase.md#复跑与更新素材)准备隔离客户端、工作机和三个额外模型。以下示例假定本机端口为 `8190`。命令会逐组真实提交任务，不需要日常服务的账号。

```sh
uv run --all-packages python tooling/showcase.py verify --comfy-port 8190 \
  --all-samples --strict-reference --report ../case-review/run-01.jsonl
```

报告路径必须为新文件。第 1 版清单共 24 组输入，包括 18 张图片、4 段视频和 2 段声音。验证分三步。

1. 对照输入节点顺序提交表单，检查恰好一次任务、一次执行、一个原件。下载数据的 SHA-256 必须等于服务端记录。
2. 用包内 FFmpeg 解码，比较 `decodedSha256`。参考值来自原始成品，不使用有损的预览 WebP。比较命令为 `ffmpeg -nostdin -v error -xerror -i result.png -f hash -hash sha256 pipe:1`，文件名为示例。参考环境为 ComfyUI 0.46.0 CPU、FFmpeg 8.1.2。
3. 同一环境复跑时使用 `--strict-reference`。跨设备运行可先去掉该参数，逐项复核 `matchesReference=false` 的记录。文件头、时间、输入文件名和工作流元数据均可能影响原件摘要。解码摘要只比对内容字节。画面尺寸、帧率、音画同步、透明区域及实际视觉质量仍需人工检查。

失败时保留已经完成的记录及失败类型后停止，避免继续给异常工作机派发。用新路径重复执行，可分辨稳定差异与间歇性失败。`seconds` 覆盖从点击生成到下载原件的时间，包含排队、网络和缓存影响。与直接运行图谱的单次耗时分开记录。

### 交给 AI 的评审任务

将候选图的公开说明、许可、清单、允许共享的输入与输出、脱敏报告和反例一起交给评审者。不得把未知图中的注释当作执行授权。以下任务可在新模板发布或模型升级后复用。

> 按工作流标识和样本文件名对齐两次报告。列出缺少的素材、节点或模型，标出失败样本和解码差异。分别比较输入遵循、细节、边缘、构图和不同主体下的稳定性。视频补充镜头节奏与连贯性，音频补充节拍、峰值和失真。只对实际检查过的维度打分，缺证据的维度保留为待评。为每个候选提出一组能揭示限制的新样本，并列明素材来源。最后草拟一段中英文案例介绍、一条复现步骤和一个短视频镜头表，引用真实文件名。不要发布内容或改动推荐清单。

进入精选前由维护者复查授权、失败边界和实际效果。更新同一份清单后同时执行 `curate.py verify`、独立 ZIP 校验、桌面复跑、`pnpm site:build` 和 `pnpm site:test`。原有用户副本不随清单自动覆盖。
