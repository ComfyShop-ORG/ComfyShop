# Getting started with ComfyShop

## Create on your computer

1. Check [Releases](https://github.com/ComfyShop-ORG/ComfyShop/releases) for a macOS Apple Silicon or Windows x64 installer. Verify its SHA-256. If no build is available, follow the [native build guide](../apps/desktop/README.md) on the target platform.
2. Start your installed copy of ComfyUI, then launch ComfyShop Personal. It checks loopback ports `8188` and `8000` in order. Select the local ComfyUI control to specify a different port. You can browse the cases with ComfyUI offline.
3. In Workflows, open Featured cases, choose **Still life in sand** and import it into your personal space. You get three transparent product images, sample outputs, a workflow and a TV board. Importing again opens your existing project.
4. Open the background workflow in that project, choose the blue bottle and match the canvas to the input aspect ratio. Click Generate once. This graph needs no extra model. Review the output and parameters under My results after the worker finishes.
5. Use the account menu to switch to the read-only Demo team. Browse saved shots and samples. Import a case into your personal space before editing.

The client uses a curated library. To reproduce a downloaded ZIP manually, extract it and use the API graph named after the workflow key in `library.json`. Select the listed inputs. Files ending in `.upstream.json` are the original editor graphs. Review custom nodes, files, models, network calls and costs before running imported workflows.

## Host a team workspace

Install Docker with Compose, clone the repository and run the following command in its root. This example only binds to the local machine.

```sh
COMFYSHOP_BIND=127.0.0.1 docker compose up -d --build --wait
```

Open the [local site](http://127.0.0.1:8688), register, download a worker package from Workers, start it on the computer running ComfyUI and approve its connection. Import an API graph from the case ZIP and select its inputs. For remote workers and teams, configure a reachable URL, access control, HTTPS, storage and backups. See the [deployment guide in Chinese](deployment.md).

## Troubleshoot

- If the client is offline, check the listening port in the ComfyUI log. Personal connects only to an instance on this computer.
- If a run is blocked, check available nodes and models in Workers. The case details list additional model files and paths. Try the four-image contact sheet to check the connection without extra weights.
- For unexpected results, review the workflow version, inputs and output dimensions. Include redacted steps when [reporting an issue](https://github.com/ComfyShop-ORG/ComfyShop/issues/new/choose).
