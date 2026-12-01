# Product backgrounds · 商品换背景

[English](#english) · [简体中文](#简体中文)

## English

Run the workflow shown in the [ComfyShop walkthrough](https://comfyshop-org.github.io/ComfyShop/). It composites a transparent product PNG onto a solid color and produces a 1254 × 1254 PNG. ComfyUI 0.46.0 was used for the example. The workflow uses built-in nodes and can run on CPU. It needs no models or hosted API credentials.

[Download the example bundle](https://github.com/ComfyShop-ORG/ComfyShop/releases/latest/download/product-background-example.zip) · [Start ComfyShop](https://github.com/ComfyShop-ORG/ComfyShop/blob/main/README.en.md#docker-quick-start)

### Run one image

1. Start ComfyUI and [connect it as a work machine](https://github.com/ComfyShop-ORG/ComfyShop/blob/main/integrations/comfyui/README.md). Wait for the work machine to show as online.
2. From **Workspace → Workflows**, import [workflow.api.json](workflow.api.json) and name it **Product background**. Open its generation form and upload [cyan-flask.png](samples/cyan-flask.png) as the reference image.
3. Leave the other values at their defaults, choose your work machine, and select **Generate**. Open **Workspace → Results** and download the original. Expect a teal flask on a warm beige background.

### Run a team batch and deliver it

1. Switch to a team space with a connected work machine. Import the same workflow there. In the team Asset library, upload the [three sample PNGs](samples) with their filenames intact.
2. Create a project. Select **Choose a workflow**, open **Workspace workflows**, then open **Product background**. Select **Batch generation → Import CSV** and choose [batch.csv](batch.csv). Validate and submit the three rows.
3. Open the batch under **Generation batches**. When all three rows succeed, select **Edit and rerun** on the Vase row. Open **Advanced parameters**, enter `12760267` in the `color` field, and generate again. The new vase image has a light purple background. Workflow authors can move this field to the main form, as in the recording.
4. Select **View batch outputs**. Verify there are four results, including the two vase versions. Select the flask, speaker, and revised vase, then mark them picked. **Download picked outputs** gives you a ZIP with three original PNGs and `manifest.csv`. The manifest shows each file's batch row, workflow version, and path in the ZIP.

[Share a trial result or setup issue](https://github.com/ComfyShop-ORG/ComfyShop/issues/new?template=pilot.yml)

## 简体中文

这套工作流与 [ComfyShop 实录](https://comfyshop-org.github.io/ComfyShop/#zh) 使用的相同。它将透明底商品 PNG 合成到纯色背景上，输出 1254 × 1254 的 PNG。示例使用 ComfyUI 0.46.0 验证，只用内置节点。可在 CPU 模式运行，无需下载安装模型或配置云端 API 密钥。

[下载完整示例](https://github.com/ComfyShop-ORG/ComfyShop/releases/latest/download/product-background-example.zip) · [启动 ComfyShop](https://github.com/ComfyShop-ORG/ComfyShop#docker-快速启动)

### 先跑一张图

1. 启动 ComfyUI 并 [接入工作机](https://github.com/ComfyShop-ORG/ComfyShop/blob/main/integrations/comfyui/README.md)，等到工作机在线。
2. 在「我的 → 工作流」导入 [workflow.api.json](workflow.api.json)，将它命名为「商品换背景」。打开生成表单，将 [cyan-flask.png](samples/cyan-flask.png) 上传到参考图字段。
3. 保持其他参数默认值，选中工作机并点「生成」。在「我的 → 结果」下载原件，应得到米色背景的蓝绿色保温瓶图片。

### 在团队空间批量生成并交付

1. 切到已接入工作机的团队空间，导入同一份工作流。在团队资产库上传 [三张样例图](samples)，保留原文件名。
2. 新建项目，从「选工作流生成 → 当前空间工作流」打开「商品换背景」。在「批量生成 → 导入 CSV」选 [batch.csv](batch.csv)，逐行校验后提交三行。
3. 在项目的「生成批次」打开这批任务。三行完成后，在 Vase 行点「改参重做」。展开「高级参数」，将 `color` 改为 `12760267`，重新生成。新图的背景是淡紫色。工作流作者也可像实录中一样把颜色移到常用参数里。
4. 点击「查看本批成品」，应看到四份成品，其中花瓶有新旧两份。选择保温瓶、音箱和改好的花瓶并标记入选，再下载。ZIP 中有三张原始 PNG 和 `manifest.csv`，清单记录每件成品对应的批次行、工作流版本及包内路径。

[反馈试用结果或启动问题](https://github.com/ComfyShop-ORG/ComfyShop/issues/new?template=pilot.yml)

### 样例素材来源

三张透明底参考图由内置 ImageGen 生成。提示词要求真实质感、正视棚拍、居中、透明背景，画面只有一件无品牌商品。三件商品分别是带拉丝金属盖的哑光蓝绿色保温瓶、蜂蜜色带竖向釉纹的圆身陶瓷花瓶、象牙白织物圆筒音箱。
