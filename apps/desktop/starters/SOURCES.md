# ComfyShop 创作案例 · Sample credits

包内的 `library.json` 记录工作流、输入节点编号、结果、模型、来源、文件 SHA-256 及中英文说明。`*.upstream.json` 是上游画布，其他工作流 JSON 是供 ComfyShop 导入的 ComfyUI API 图。首个样例的文件名已填入图中。其他样例只替换 `inputs` 指定的文件，参数不变。

The manifest lists file digests, input node IDs, sample outputs, model requirements and bilingual notes. Import the API graph named after a workflow key. Supply the files listed under `samples[].inputs` in node order. Files ending in `.upstream.json` preserve the original editor graphs.

## 模板与改编 · Templates

原图来自 [Comfy-Org/workflow_templates](https://github.com/Comfy-Org/workflow_templates)，取自 [comfyui-workflow-templates-json 0.1.159](https://pypi.org/project/comfyui-workflow-templates-json/0.1.159/) 中署名 ComfyUI 的模板。保留原始文件和 [MIT 许可](LICENSE)。ComfyShop 对以下图做了改编，未获得上游认证。

| API graph                           | Upstream                                       | 改动                                                               |
| ----------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| utility_interpolation_image_upscale | utility_interpolation_image_upscale            | 保留 Lanczos 2×，去掉比较界面                                      |
| utility_image_stitch                | utility_image_stitch                           | 保留拼接顺序，使用 ImageScale 控制裁切                             |
| product-background                  | basic_mask_operations_and_compositing          | 将合成示例与项目原有透明商品换底流程结合，保留透明度反转和底色选择 |
| light                               | basic_image_color_adjustment                   | 提取亮度和对比度练习，以原生节点替代交互子图                       |
| restore                             | utility-gan_upscaler                           | 展开视频输入、逐帧放大和编码，保持帧率                             |
| cutout                              | utility_birefnet_remove_background             | 展开抠图子图，导出带透明度的图像                                   |
| depth                               | utility_depth_anything3_image_depth_estimation | 展开单目深度子图，使用 min_max 并裁剪天空区域                      |

其余图由 ComfyShop 组合原生节点实现。每个独立压缩包只收录本案例所用文件。模型须由使用者按相应模型卡自行获取，安装目录和所测文件摘要见清单。包内无模型权重。参考 [BiRefNet](https://huggingface.co/Comfy-Org/BiRefNet)、[Depth Anything 3](https://huggingface.co/Comfy-Org/Depth-Anything-3)、[Real-ESRGAN](https://huggingface.co/Comfy-Org/Real-ESRGAN)。

## 输入与结果 · Inputs and results

- 大都会艺术博物馆 [The Met Open Access](https://www.metmuseum.org/hubs/open-access)，使用公开标记为 Public Domain 的图像，CC0。文件名中的编号对应 Vincent van Gogh [Irises](https://www.metmuseum.org/art/collection/search/436528)、Katsushika Hokusai [Under the Wave off Kanagawa](https://www.metmuseum.org/art/collection/search/45434)、J. M. W. Turner [Venice, from the Porch of Madonna della Salute](https://www.metmuseum.org/art/collection/search/437853)、Édouard Manet [The Monet Family in Their Garden at Argenteuil](https://www.metmuseum.org/art/collection/search/436965)。
- Rachel Michetti， [Coffee](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee)，CC0，来自 [scikit-image v0.25.2](https://github.com/scikit-image/scikit-image/blob/v0.25.2/skimage/data/coffee.png)。
- `mei-*`、`lu-*` 为项目角色工作室的虚构角色素材。商品 PNG 为项目的 AI 生成示例，包含水瓶、音箱、陶瓶。`mini-*` 是用角色表情制作的三帧 128 × 128 测试片。`dawn.wav` 和 `dusk.wav` 是为案例合成的两段原创音符，无外部采样。
- 图像样例以 ComfyUI 的 WebP 预览保存，视频和音频保留实际导出文件。`outputSha256` 对应此次运行的原始输出，`files` 对应包内文件。`decodedSha256` 对应原件经 FFmpeg 8.1.2 解码后使用 `-f hash -hash sha256` 的内容摘要。元数据会改变文件摘要，设备、编码器或解码器差异也可能改变内容摘要。`seconds` 是单次 CPU 运行至取回结果的观测耗时，含轮询和缓存影响。
- ComfyShop contributions and original sample materials © 2026 ComfyShop contributors, available under the MIT terms in [LICENSE](LICENSE). The upstream license and public-domain credits remain with their respective sources. No model weights are bundled. Samples are reference media, never simulated user jobs.
