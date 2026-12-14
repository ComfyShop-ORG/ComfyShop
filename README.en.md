# ComfyShop

[简体中文](README.md) · **English**

<p>
  <img src="packages/tokens/src/brand/comfyshop-logo.svg" alt="ComfyShop icon" width="64" />
  <img src="packages/tokens/src/brand/comfyshop-wordmark.svg" alt="ComfyShop wordmark" width="192" />
</p>

**Turn a ComfyUI workflow into a form you can run.** Pick inputs, adjust settings and inspect original outputs on your computer. Self-host ComfyShop to share workflows, projects and TV storyboards with a team while keeping each run reproducible.

[First run](docs/quickstart.en.md) · [Releases](https://github.com/ComfyShop-ORG/ComfyShop/releases) · [Docker](#docker-quick-start) · [60-second tour](docs/showcase/start.mp4) · [Contribute](CONTRIBUTING.md) · [Report an issue](https://github.com/ComfyShop-ORG/ComfyShop/issues/new/choose)

[![GitHub Actions CI](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml) · [MIT License](LICENSE)

![Featured cases in ComfyShop Personal](docs/showcase/cases.jpg)

## Choose a starting point

| Goal                  | Start here                                                                                                                                                  | Requirements                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Connect local ComfyUI | [Personal desktop](docs/quickstart.en.md) checks ports `8188` and `8000` automatically                                                                      | Apple silicon Mac or Windows x64                            |
| See the results first | [Four walkthroughs and subtitles](docs/showcase.md) · [Samples and credits](apps/desktop/starters/SOURCES.md)                                               | No GPU needed for browsing                                  |
| Work together         | [Docker quick start](#docker-quick-start) · [Teams (Chinese)](docs/docker-team-setup.md)                                                                    | Self-hosted service and reachable workers                   |
| Connect tools         | [ComfyUI worker](integrations/comfyui/README.md) · [RunningHub](integrations/runninghub-worker/README.md) · [Skill](integrations/skills/comfyshop/SKILL.md) | Account and execution environment for the selected provider |

Personal starts with two sample workflows. Open **Workflows → Featured cases → Still life in sand** and import the project into your personal space. Open its background workflow and choose the blue bottle. Or use the account menu to explore the read-only Demo team, sample media and TV boards.

**Seven cases, twelve workflows.** Seven graphs adapt ComfyUI templates and five are original. Nine use built-in nodes without additional models. The other three list the required models. Each case includes real outputs, inputs and settings. See the [review and reproduction guide (Chinese)](docs/curation.md). Install ComfyUI and any required models separately.

The interface supports Simplified Chinese, Traditional Chinese for Taiwan, English, Japanese and Korean. Cases include Chinese and English descriptions. User content stays in its original language.

## From workflow to output

1. **Publish workflows your team can reuse.** Export an API JSON file from ComfyUI and import it into ComfyShop. The author can organize form fields, add hints, and set defaults. A workflow version becomes eligible for publication after a successful execution. The author can keep editing a separate draft.
2. **Submit generation jobs from the browser.** Choose a workflow and enter its inputs. ComfyUI workflows use one of your online workers. RunningHub workflows use your connection for the matching RunningHub site. The platform assigns a worker for official models. You can follow the job from the queue through execution.
3. **Track every execution.** A job can run more than once. Each execution records its workflow version, actual inputs, seed when applicable, and original outputs. In **My Workspace → Results (我的 → 结果)**, completed executions remain available if a later run in the batch fails. Load settings from a past execution to run it again.
4. **Share selected work.** Select outputs and a cover from a successful execution. The publication dialog selects **Share all inputs, including assets** by default. Visitors can view the parameters and download the listed reference files. Choose **Share parameters** or **Share outputs only** to keep reference files private.

[Detailed product behavior (Chinese)](docs/requirements.md)

## Get started

### Docker quick start

Install Docker and Docker Compose on the machine that will host the platform. This example binds to the local computer only. For remote workers, configure network access, allowed origins and the public URL before changing the bind address. See the [deployment guide (Chinese)](docs/deployment.md).

```sh
git clone https://github.com/ComfyShop-ORG/ComfyShop.git
cd ComfyShop
COMFYSHOP_BIND=127.0.0.1 docker compose up -d --build --wait
```

1. Open ComfyShop and choose **Sign in → Create account**. If the platform and worker run on the same machine, open `http://127.0.0.1:8688` on that machine. For a separate worker, use a server IP address or domain the worker can reach.
2. Open **Machines** and download the worker package. The bundled `worker.json` uses the platform address from the download request by default. Set `COMFYSHOP_PUBLIC_URL` on the server to specify the platform's external address. Extract and start the package on a GPU machine already running ComfyUI, then approve the connection in the browser.
3. Import **ComfyUI API JSON** under **Workspace → Workflows**. Open **Edit image** from an image input, a result, the asset library, or TV. Crop, adjust colors, annotate, and combine layers in the browser. Inpainting and outpainting use a work machine in the current space with the [required Qwen nodes and models (Chinese)](docs/deployment.md#图片编辑). You can keep editing or undo a generated change. **Apply to input** replaces only the selected image.

The default Compose stack keeps SQLite and media in the volume mounted at `/data`. The team stack uses PostgreSQL and can store media locally, in RustFS, or in an external S3-compatible bucket. Anyone who can reach the instance can browse public workflows and published work. For team-only use, put the instance on a private network or behind an access-controlled gateway. [Ports, HTTPS, and backups (Chinese)](docs/deployment.md)

### Local development

Use Node.js 22.13 or later in the 22.x line, or Node.js 24 or later. You also need pnpm 12.21.0, uv, and the Python 3.12 version specified in `.python-version`. Install `ffmpeg` and `ffprobe` to process video with the local API or run video-related tests.

```sh
pnpm install --frozen-lockfile
uv sync --all-packages --locked
pnpm dev
```

The default development web address is `http://127.0.0.1:5173`. API documentation is at `http://127.0.0.1:8688/docs`. To run the production build locally, run `pnpm build` followed by `pnpm start`.

## Screenshots and tours

| [Organize a project](docs/showcase/start.mp4)  | [Edit an image](docs/showcase/edit.mp4)           |
| ---------------------------------------------- | ------------------------------------------------- |
| ![Project assets](docs/showcase/project.jpg)   | ![Color adjustment](docs/showcase/editor.jpg)     |
| [Plan three shots in TV](docs/showcase/tv.mp4) | [Explore the Demo team](docs/showcase/spaces.mp4) |
| ![TV storyboard](docs/showcase/storyboard.jpg) | ![Demo team](docs/showcase/demo.jpg)              |

[Cases at mobile width](docs/showcase/mobile.jpg) · [Public catalog](docs/screenshots/desktop-catalog.jpg) · [Subtitles and offline site](docs/showcase.md)

## Connect GPU workers

The worker runs as a standalone process or as a ComfyUI plugin. Install the required models and custom nodes in the ComfyUI environment that will execute the workflow. Each account can connect multiple workers and choose which one runs a job. [Installation, manual pairing, and recovery (Chinese)](integrations/comfyui/README.md)

## Use the Skill

Open **Account → Install Skill (账户 → 安装 Skill)** or visit `/skill` to configure Codex or Claude Code. The Skill signs in separately with the same account permissions. It can find workflows, prepare multiple input sets, submit jobs, and retrieve outputs. Each distinct input set is queued as a separate job. [Skill instructions (Chinese)](integrations/skills/comfyshop/SKILL.md) · [Platform commands (Chinese)](integrations/skills/comfyshop/SKILL.md#命令行子技能)

## Data and migrations

See `.env.example` for available settings and data locations. The production startup command applies Alembic migrations. To retain existing data, back up the database and media using the instructions for your deployment. [Deployment and backups (Chinese)](docs/deployment.md) · [Example environment configuration](.env.example)

## Project layout and checks

| Directory      | Contents                                                                     |
| -------------- | ---------------------------------------------------------------------------- |
| `apps/desktop` | Personal desktop client and cases                                            |
| `apps/web`     | React interface                                                              |
| `apps/api`     | FastAPI, job and access rules, and Alembic migrations                        |
| `packages`     | Typed API client, UI components, and design tokens                           |
| `integrations` | ComfyUI, official and RunningHub workers, and the Skill for external clients |
| `libs`         | Shared worker protocol and media processing libraries                        |

```sh
uv run --all-packages playwright install --only-shell chromium
pnpm check
pnpm format:check
pnpm test
pnpm build
pnpm site:build
pnpm site:test
```

GitHub Actions also checks that the generated OpenAPI contract is current and that the database models match the migrations. [Architecture (Chinese)](docs/architecture.md) · [Design system (Chinese)](docs/design-system.md) · [Verification guide (Chinese)](docs/verification.md) · [CI workflow](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml)

## Community

[Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Report a security issue](SECURITY.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Integrations (Chinese)](docs/extensions.md) · [Release builds (Chinese)](docs/release.md) · [Readiness audit (Chinese)](docs/open-source-audit.md)

## License

ComfyShop source code is available under the [MIT License](LICENSE). See [credits](apps/desktop/starters/SOURCES.md) for sample media and upstream templates. Models and third-party components retain their own terms.
