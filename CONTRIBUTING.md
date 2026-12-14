# Contributing to ComfyShop · 参与贡献

欢迎中文或英文的复现记录、工作流、翻译、文档和代码。欢迎先在 [Issues](https://github.com/ComfyShop-ORG/ComfyShop/issues) 搜索相同问题。涉及隐私或安全时请使用[私下报告流程](SECURITY.md)。参与者遵守[社区行为规范](CODE_OF_CONDUCT.md)。

We welcome reproductions, workflow examples, translations, documentation and code in English or Chinese. Check [existing issues](https://github.com/ComfyShop-ORG/ComfyShop/issues) and read the [code of conduct](CODE_OF_CONDUCT.md). Report sensitive issues [privately](SECURITY.md).

## 第一次贡献 · First contributions

从下面选一个具体任务，在 Issue 里写明平台和预期结果即可开始。需要产品决策或调整接口的改动，先说明使用场景和影响范围。

- **验证首张图。** 用独立数据目录完成 [个人版上手流程](apps/desktop/README.md)，记录从启动到第一张成品的用时、首个卡点和复现步骤。
- **检查一种语言。** 在桌面与 320 px 宽度验证同一个操作，附上有上下文的原文、译文和脱敏截图。保留插值参数与复数规则。
- **复现一个工作流。** 从[导入指南](docs/workflow-import-guide.md)选择一种输入类型，提交最小 API 图、节点与模型要求、可再分发的素材及真实输出。说明失败条件。
- **补一个回归测试。** 从 [架构索引](docs/architecture.md)找到现有入口，先展示失败的断言，再提供最小修复。

Useful first contributions include timing a fresh desktop run, checking a translation at desktop and 320 px widths, reducing a workflow to a reproducible graph, or adding a failing regression test. For a new feature, describe the use case and the smallest change that supports it.

See the [extension guide](docs/extensions.md) for runnable CLI and Python examples, workflow review, worker integration, translation and test paths. [扩展指南](docs/extensions.md)提供只读示例、工作机接入点与分项验收方法。

## 开发与检查 · Development

Use a fresh checkout and a separate data directory. Install Node.js 24, pnpm 12.21.0, uv, Python 3.12, FFmpeg and FFprobe. Desktop packaging has [additional requirements](apps/desktop/README.md). See [verification](docs/verification.md) for the optional PostgreSQL suite and model cache.

```sh
pnpm install --frozen-lockfile
uv sync --locked --all-packages
uv run --all-packages playwright install --only-shell chromium
pnpm dev
```

按实际改动选用检查。运行浏览器测试前应构建网页。提交时记录已验证的平台和没有覆盖的部分。

| Area · 范围       | Checks · 验证                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| Shared UI, tokens | `pnpm tokens`, `pnpm --filter @comfyshop/web test`, desktop and narrow screenshots                            |
| API and data      | `pnpm api:generate`, `pnpm test:python apps/api/tests/test_auth.py`, Alembic checks on a disposable database  |
| Desktop           | `pnpm exec tsc -p apps/desktop/tsconfig.json`, `uv run --all-packages pytest apps/desktop/test_desktop.py`    |
| Release           | `pnpm check`, `pnpm format:check`, `pnpm check:infra`, `pnpm test`, `pnpm build`, `pnpm check:secrets:staged` |

Use a small focused branch. Match the nearest existing implementation. Keep generated contracts in sync with the API, use Alembic for schema changes, and keep GPU work in the worker. Test permissions from both personal and team spaces where relevant. Keep real accounts, credentials, private URLs, logs and originals out of commits.

## 工作流与素材 · Workflows and media

提供上游 URL、固定版本或提交、改动说明、每份素材的作者与许可、必要节点、模型和最小运行环境。保留种子、图谱版本、选用参数、实测成品及已知边界。只有获得分发许可的文件可以随仓库提供。模型权重、付费服务密钥和私人创作记录留在本机。

Include the source revision, author and redistribution terms for every asset, the adapted graph, model and node requirements, inputs, parameters, output and limitations. Keep weights, credentials and private histories out of the repository. Use the workflow issue form to propose a candidate before uploading large media.

## 提交与审阅 · Pull requests

一个 PR 解决一个问题。说明影响范围、复现方式和回退办法，列出新增依赖及许可。先运行相关测试，再提交到当前公开分支。公开快照可能替换历史，保留自己的分支和提交号，必要时在新的公开基线上重放改动。

Each PR should address one issue. Describe the effect, reproduction, verification and rollback. List new dependencies and their licenses. Public snapshots can replace history. Keep your branch and commit IDs so you can replay the patch onto the current public base. Submit only work you have the right to share under the [project license](LICENSE), retaining applicable third-party notices.
