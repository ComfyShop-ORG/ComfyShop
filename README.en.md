# ComfyShop

[简体中文](README.md) · **English**

<p>
  <img src="packages/tokens/src/brand/comfyshop-logo.svg" alt="ComfyShop icon" width="64" />
  <img src="packages/tokens/src/brand/comfyshop-wordmark.svg" alt="ComfyShop wordmark" width="192" />
</p>

**An open-source, self-hosted ComfyUI workspace for teams.**

One person sets up the workflow. Teammates pick assets and submit jobs from a browser, using the team’s own ComfyUI work machines. Each run keeps its workflow version, inputs, and original files so the team can revise individual jobs, pick the results, and deliver them together. You host the app and its data.

[Watch the demo](https://comfyshop-org.github.io/ComfyShop/) · [Run your first job](#docker-quick-start) · [Try the same product workflow](examples/product-background/README.md#english)

[![Batch generation and output selection for a product catalog](docs/showcase/product-background.jpg)](https://comfyshop-org.github.io/ComfyShop/)

[![GitHub Actions CI](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml) · [MIT License](LICENSE)

## How a team uses it

1. **Publish workflows your team can reuse.** Export an API JSON file from ComfyUI and import it into ComfyShop. The author can organize form fields, add hints, and set defaults. A workflow version becomes eligible for publication after a successful execution. The author can keep editing a separate draft.
2. **Run a project batch.** Pick assets from the library or load a CSV with inputs for each row. A team work machine runs the jobs. The workspace keeps the assets, runs, and outputs together and records who submitted each job.
3. **Revise one row and deliver the selected files.** Open one run's inputs from the batch, change them, and submit it again. Both versions of the output stay in the project. A delivery ZIP contains the selected originals and a manifest with the batch row, workflow version, and file path.

ComfyShop supports English, Simplified Chinese, Traditional Chinese for Taiwan, Japanese, and Korean. Personal and team workspaces can also use [RunningHub connections](integrations/runninghub-worker/README.md). [Product documentation (Chinese)](docs/requirements.md) · [Share feedback from a pilot](https://github.com/ComfyShop-ORG/ComfyShop/issues/new?template=pilot.yml)

## Get started

### Docker quick start

Install Docker and Docker Compose on the machine that will host the platform. Download the image archive for your Docker host from [Release v0.1.1](https://github.com/ComfyShop-ORG/ComfyShop/releases/tag/v0.1.1). Choose `linux-amd64.tar.gz` for x86-64 or `linux-arm64.tar.gz` for ARM64, including Docker Desktop on Apple Silicon.

```sh
docker load -i comfyshop-v0.1.1-linux-amd64.tar.gz
git clone --branch v0.1.1 --depth 1 https://github.com/ComfyShop-ORG/ComfyShop.git
cd ComfyShop
COMFYSHOP_IMAGE=comfyshop:v0.1.1 docker compose up -d --no-build --pull never --wait
```

1. Open ComfyShop and choose **Sign in → Create account**. If the platform and worker run on the same machine, open `http://localhost:8688` on that machine. For a separate worker, use a server IP address or domain the worker can reach.
2. Open **Machines** and download the worker package. The bundled `worker.json` uses the platform address from the download request by default. Set `COMFYSHOP_PUBLIC_URL` on the server to specify the platform's external address. Extract and start the package on a GPU machine already running ComfyUI, then approve the connection in the browser.
3. Import a **ComfyUI API JSON** file under **Workspace → Workflows**. Select a work machine and submit a task. The demo's [sample workflow and assets](examples/product-background/README.md#english) run without a model. Open **Workspace → Results** to view or download the originals.

Pass your downloaded file path to `docker load`. In PowerShell, set `$env:COMFYSHOP_IMAGE = 'comfyshop:v0.1.1'` before running `docker compose`.

A fresh instance starts with an empty library. The default Compose stack keeps SQLite and media in the volume mounted at `/data`. The team stack uses PostgreSQL and can store media locally, in RustFS, or in an external S3-compatible bucket. Anyone who can reach the instance can browse public workflows and published work. Use a private network or an access-controlled gateway for an internal instance. [Releases](https://github.com/ComfyShop-ORG/ComfyShop/releases) · [Source builds, HTTPS, and backups (Chinese)](docs/deployment.md)

### Local development

Use Node.js 22.13 or later in the 22.x line, or Node.js 24 or later. You also need pnpm 12.21.0, uv, and the Python 3.12 version specified in `.python-version`. Install `ffmpeg` and `ffprobe` to process video with the local API or run video-related tests.

```sh
pnpm install --frozen-lockfile
uv sync --all-packages --locked
pnpm dev
```

The default development web address is `http://127.0.0.1:5173`. API documentation is at `http://127.0.0.1:8688/docs`. To run the production build locally, run `pnpm build` followed by `pnpm start`.

## Screenshots

![ComfyShop public workflow library on desktop](docs/screenshots/desktop-catalog.jpg)

### Desktop workflow and published work

![Workflow details and published work on desktop](docs/screenshots/desktop-workflow.jpg)

### Mobile

|                                        Public workflow library                                        |                                            Sign-in dialog                                            |
| :---------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------: |
| <img src="docs/screenshots/mobile-catalog.jpg" alt="Public workflow library on mobile" width="280" /> | <img src="docs/screenshots/mobile-login.jpg" alt="ComfyShop sign-in dialog on mobile" width="280" /> |

## Connect GPU workers

The worker runs as a standalone process or as a ComfyUI plugin. Install the required models and custom nodes in the ComfyUI environment that will execute the workflow. Each account can connect multiple workers and choose which one runs a job. [Installation, manual pairing, and recovery (Chinese)](integrations/comfyui/README.md)

## Use the Skill

Open **Account → Install Skill (账户 → 安装 Skill)** or visit `/skill` to configure Codex or Claude Code. The Skill signs in separately with the same account permissions. It can find workflows, prepare multiple input sets, submit jobs, and retrieve outputs. Each distinct input set is queued as a separate job. [Skill instructions (Chinese)](integrations/skills/comfyshop/SKILL.md) · [Platform commands (Chinese)](integrations/skills/comfyshop/references/operations.md)

## Data and migrations

See `.env.example` for available settings and data locations. The production startup command applies Alembic migrations. To retain existing data, back up the database and media using the instructions for your deployment. [Deployment and backups (Chinese)](docs/deployment.md) · [Example environment configuration](.env.example)

## Project layout and checks

| Directory      | Contents                                                                     |
| -------------- | ---------------------------------------------------------------------------- |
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
```

GitHub Actions also checks that the generated OpenAPI contract is current and that the database models match the migrations. [Architecture (Chinese)](docs/architecture.md) · [Design system (Chinese)](docs/design-system.md) · [Verification guide (Chinese)](docs/verification.md) · [CI workflow](https://github.com/ComfyShop-ORG/ComfyShop/actions/workflows/ci.yml)

## License

ComfyShop is distributed under the MIT License. [LICENSE](LICENSE)
