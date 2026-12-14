import asyncio
import json
import os
import re
import runpy
import sys
from io import BytesIO
from pathlib import Path
from queue import Queue
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
from zipfile import ZipFile

import httpx
import pytest
from comfyshop_worker_protocol.platform import Platform
from helpers import CATALOG, report_inventory, serve_test_app
from pydantic import SecretStr
from test_official_workflows import AUTH, OWNER, SEEDREAM, TOKEN, register, upload_body
from test_outputs import run_group
from test_tv_results import grid_files, native_results, result_catalog, result_nodes, starts_grid
from test_worker import claim_body, image_bytes

from comfyshop_api.api import auth
from comfyshop_official_worker.atlas_cloud import ATLAS_ROOT, Atlas
from comfyshop_official_worker.runner import Runner

ROOT = Path(__file__).resolve().parents[3]
SKILL = ROOT / "integrations/skills/comfyshop"


@pytest.fixture
def skill_server(settings, tmp_path, monkeypatch):
    static = tmp_path / "web"
    builder = runpy.run_path(str(ROOT / "tooling/build-skill.py"))
    builder["build_skill"](static / "downloads")
    home = tmp_path / "home"
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    config = settings.model_copy(
        update={
            "static_dir": static,
            "official_owner": OWNER,
            "worker_service_tokens": {"official": SecretStr(TOKEN)},
        }
    )
    with serve_test_app(config) as (address, web):
        yield address, home, web


def installed_skill(web, address, home, tmp_path, client_name):
    script = web.get("/downloads/install-comfyshop-skill.py")
    assert script.status_code == 200
    installer = tmp_path / "install.py"
    installer.write_bytes(script.content)
    bootstrap = runpy.run_path(str(installer))
    install = bootstrap["parser"]().parse_args(["--server", address, "install", client_name])
    assert bootstrap["run"](install) == (None, 0)
    client_folder = ".agents" if client_name == "codex" else ".claude"
    skill = home / client_folder / "skills/comfyshop"
    assert (skill / "SKILL.md").read_bytes() == (SKILL / "SKILL.md").read_bytes()
    assert (skill / "scripts/comfyshop.py").read_bytes() == script.content
    assert json.loads((skill / "platform.json").read_text()) == {"server": address}
    return runpy.run_path(str(skill / "scripts/comfyshop.py"))


def skill_runner(skill, tmp_path):
    parse = skill["parser"]().parse_args

    def run(*args, body=None):
        if body is not None:
            payload = tmp_path / "payload.json"
            payload.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
            args = (*args, "--body", str(payload))
        result, status = skill["run"](parse(args))
        assert status == 0, result
        return result

    return run


def test_skill_covers_user_api_contract(tmp_path, monkeypatch):
    skill = runpy.run_path(str(SKILL / "scripts/comfyshop.py"))
    openapi = json.loads((ROOT / "packages/api-client/openapi.json").read_text())
    paths = openapi["paths"]
    assert (
        list(skill["WORKFLOW_CATEGORIES"])
        == openapi["components"]["schemas"]["WorkflowCategory"]["enum"]
    )
    covered = dedicated_endpoints(skill, paths, tmp_path, monkeypatch)
    aliases = json.loads((SKILL / "operations.json").read_text())
    assert aliases.keys() == skill["OPERATIONS"].keys()
    for name, operation in skill["OPERATIONS"].items():
        assert (operation.method, operation.path) not in covered
        endpoint = paths["/api/v1" + operation.path][operation.method.lower()]
        alias = aliases[name]
        assert endpoint["operationId"] == (alias if isinstance(alias, str) else alias["id"])
        assert operation.output == ("json" if isinstance(alias, str) else alias["output"])
        assert set(operation.filters) == query_names(endpoint)
        assert operation.payload == endpoint.get("requestBody", {}).get("required", False)
        if operation.payload:
            content_type = "application/octet-stream" if operation.binary else "application/json"
            assert content_type in endpoint["requestBody"]["content"]
        covered.add((operation.method, operation.path))
    relevant = {
        (verb.upper(), path.removeprefix("/api/v1"))
        for path, methods in paths.items()
        if path.startswith("/api/v1/") and not path.startswith("/api/v1/worker/")
        for verb in methods
    }
    browser_only = {("GET", "/web-push"), ("PUT", "/web-push"), ("DELETE", "/web-push")}
    # 侧栏需要浏览器实时选区，CLI 不直接调用模型。
    browser_only.add(("POST", "/tvs/{tv_id}/assistant"))
    assert not browser_only & covered
    assert covered | browser_only == relevant


def query_names(endpoint):
    return {p["name"] for p in endpoint.get("parameters", ()) if p["in"] == "query"}


def dedicated_endpoints(skill, paths, tmp_path, monkeypatch):
    """专用命令不走通用操作表。在发送前截取请求，合并互斥参数的不同用法。"""
    record = str(uuid4())
    plan = tmp_path / "task.json"
    plan.write_text(json.dumps({"idempotencyKey": record}))
    config = str(tmp_path / "worker.json")
    team = ["--workspace-team", record]
    owner = ["--workspace-owner", record]
    dedicated = {
        ("GET", "/auth/session"): [],
        ("POST", "/auth/login"): [],
        ("POST", "/auth/logout"): [],
        ("POST", "/auth/register"): [],
        ("GET", "/workflows"): [
            ["workflows", *team, "--scope", "mine", "--project-id", record],
            ["workflows", *owner, "--category", "image", "--search", "test"],
            ["workflows", "--output-kind", "image", "--inpaint-artifact", record],
            ["workflows", "--sort", "updated", "--cursor", "page", "--limit", "5"],
            ["workflows", "--author", "owner", "--public-team-id", record],
        ],
        ("GET", "/workflows/{workflow_id}/inputs"): [
            ["form", record, record, *team, "--version", record, "--from-execution", record],
            ["form", record, record, "--from-work", record],
        ],
        ("POST", "/tasks"): [["submit", str(plan), *team]],
        ("GET", "/tasks/{task_id}/progress"): [
            ["progress", record, *team, "--include-takeover-history"],
            ["progress", record, *owner],
        ],
        ("GET", "/machines"): [["machines", *team]],
        ("POST", "/machines"): [["machine-create", "test", *team, "--out", config]],
        ("POST", "/machines/{machine_id}/rotate"): [
            ["machine-rotate", record, *team, "--out", config]
        ],
        ("GET", "/artifacts/{artifact_id}/file"): [["download", record, str(tmp_path / "file")]],
        ("PUT", "/assets/{asset_id}"): [
            ["upload", str(plan), "--asset-id", record, "--no-save-on-submit"]
        ],
    }
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    monkeypatch.setattr(skill["Client"], "csrf", lambda self: "test")
    send = Mock(side_effect=RuntimeError("已截取请求"))
    monkeypatch.setattr(skill["Client"], "open", send)
    parse = skill["parser"]().parse_args
    for (method, path), calls in dedicated.items():
        endpoint = paths["/api/v1" + path][method.lower()]
        filters = set()
        for args in calls:
            with pytest.raises(RuntimeError, match="已截取请求"):
                skill["run"](parse(["--server", "http://testserver", *args]))
            verb, url = send.call_args.args
            request = urlsplit(url)
            assert (verb, request.path) == (method, re.sub(r"\{\w+\}", record, path))
            filters.update(parse_qs(request.query))
        assert filters == query_names(endpoint), path
    return set(dedicated)


def test_skill_download_installs_into_both_client_directories(skill_server, tmp_path):
    address, home, web = skill_server
    for client_name in ("codex", "claude-code"):
        skill = installed_skill(web, address, home, tmp_path, client_name)
        target = Path(skill["__file__"]).parents[1]
        links = set(
            re.findall(r"\]\((skills/[^)]+/SKILL\.md)\)", (target / "SKILL.md").read_text())
        )
        assert links == {
            path.relative_to(SKILL).as_posix() for path in SKILL.glob("skills/*/SKILL.md")
        }
        for name in links:
            assert (target / name).read_bytes() == (SKILL / name).read_bytes()
        account = skill["parser"]().parse_args(["account"])
        assert skill["run"](account) == ({"server": address, "user": None}, 0)


@pytest.mark.parametrize("client_name", ["codex", "claude-code"])
def test_skill_upgrade_requires_complete_bundle(skill_server, tmp_path, client_name):
    address, home, web = skill_server
    archive = tmp_path / "web/downloads/comfyshop-skill.zip"
    installer = runpy.run_path(str(archive.with_name("install-comfyshop-skill.py")))
    target = home / installer["CLIENTS"][client_name] / "skills/comfyshop"
    (target / "references").mkdir(parents=True)
    previous = target / "references/operations.md"
    previous.write_text("旧版平台操作")
    (target / "platform.json").write_text(json.dumps({"server": address}))
    original = archive.read_bytes()
    missing = "comfyshop/skills/comfyshop-storyboard/SKILL.md"
    extra = "comfyshop/skills/comfyshop-other/SKILL.md"
    with ZipFile(BytesIO(original)) as source:
        for names in (set(source.namelist()) - {missing}, set(source.namelist()) | {extra}):
            with ZipFile(archive, "w") as bundle:
                for name in names:
                    bundle.writestr(name, "未列出的子技能" if name == extra else source.read(name))
            with pytest.raises(installer["ClientError"], match="安装包内容不完整"):
                installer["install"](address, client_name)
            assert previous.read_text() == "旧版平台操作"
    archive.write_bytes(original)
    installed_skill(web, address, home, tmp_path, client_name)
    assert not previous.exists()
    assert (target.parent / missing).is_file()


def test_installed_skill_scopes_prompt_library_and_usage(skill_server, tmp_path):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")
    run = skill_runner(skill, tmp_path)
    skill["Client"](address).login("prompt-owner", "local-test-password", register=True)
    team = run("call", "team.create", body={"name": "Studio"})
    scope = ["--query", f"workspace_team={team['id']}"]
    official = run("call", "prompt.list", "--query", "source=official", *scope)["items"][0]
    data = {"name": "日光", "content": "{{人物}}看向窗外", "category": "摄影"}
    preset = run("call", "prompt.create", *scope, body=data)
    assert run("call", "prompt.list")["items"] == []
    updated = run("call", "prompt.update", preset["id"], *scope, body=data | {"name": "侧光"})
    assert run("call", "prompt.list", *scope, "--query", "search=侧光")["items"] == [updated]
    run("call", "prompt.favorite", official["id"], *scope, body={"favorite": True})
    assert run("call", "prompt.list", "--query", "source=favorites")["items"] == []
    favorites = run("call", "prompt.list", *scope, "--query", "source=favorites")["items"]
    assert favorites == [official | {"favorite": True}]
    ids = [official["id"], preset["id"]]
    run("call", "prompt.use", *scope, body={"ids": ids})
    recent = run("call", "prompt.list", *scope, "--query", "source=recent")["items"]
    assert {item["id"] for item in recent} == set(ids)
    run("call", "prompt.delete", preset["id"], *scope)
    assert run("call", "prompt.list", *scope)["items"] == []


def test_installed_skill_changes_tv_layout_and_expands_results(
    skill_server, tmp_path, monkeypatch, capsys
):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")
    run = skill_runner(skill, tmp_path)
    skill["Client"](address).login(**register(web, "tv-owner"))
    machine = web.post("/api/v1/machines", json={"name": "工作机"}).raise_for_status().json()
    with httpx.Client(
        base_url=address, headers={"Authorization": "Bearer " + machine["apiKey"]}, trust_env=False
    ) as worker:
        report_inventory(worker, result_catalog())
        tv, _, node, flow, schema = starts_grid(web, machine["machine"]["id"], {})
        version = (flow["id"], flow["versionId"])
        assert run("call", "workflow.tv-result-layout", *version)["layout"]["mode"] == "grid"
        run("call", "workflow.set-tv-result-layout", *version, body={"layout": None})
        assert run("call", "workflow.tv-result-layout", *version)["layout"] is None
        target = (tv["id"], node["id"])
        key = str(uuid4())
        monkeypatch.setattr(sys, "argv", ["comfyshop.py", "call", "tv.run", *target, key])
        capsys.readouterr()
        assert skill["main"]() == 0
        assert capsys.readouterr().out.strip() == "null"
        task = run(
            "call",
            "tv.generate",
            *target,
            body={
                "revision": tv["revision"],
                "inputSchemaHash": schema,
                "requestKey": key,
            },
        )
        queued = run("call", "tv.run", *target, key)
        assert (queued["id"], queued["status"]) == (task["id"], "queued")
        artifacts = native_results(worker, task, grid_files(2))
        completed = run("call", "tv.run", *target, key)
        assert (completed["id"], completed["status"]) == (task["id"], "succeeded")
    canvas = run("call", "tv.get", tv["id"])
    current = canvas["outputs"][node["id"]][0]
    assert current["expandable"]
    body = {"revision": canvas["revision"], "artifactId": current["id"]}
    expanded = run("call", "tv.expand-results", *target, body=body)
    assert set(result_nodes(expanded)) == {item["id"] for item in artifacts}
    assert run("call", "tv.expand-results", *target, body=body) == expanded


@pytest.mark.parametrize("team_space", [False, True], ids=["personal", "team"])
def test_installed_skill_round_trips_native_workflow_files(
    skill_server, tmp_path, team_space, capsys
):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")
    parse = skill["parser"]().parse_args
    skill["Client"](address).login("workflow-owner", "local-test-password", register=True)
    team_args, workspace = [], []
    import_operation, update_operation = "workflow.import", "workflow.update"
    if team_space:
        team_body = tmp_path / "team.json"
        team_body.write_text(json.dumps({"name": "Studio"}))
        team, _ = skill["run"](parse(["call", "team.create", "--body", str(team_body)]))
        team_args = [team["id"]]
        workspace = ["--query", f"workspace_team={team['id']}"]
        import_operation, update_operation = "team.import-workflow", "team.update-workflow"

    metadata = tmp_path / "metadata.json"
    metadata.write_text(json.dumps({"name": "Native workflow"}))
    editor = {"version": 0.4, "nodes": [{"id": 1, "type": "SaveImage"}], "links": []}
    native_file = tmp_path / "native.json"
    native_file.write_text(json.dumps(editor), encoding="utf-8-sig")
    capsys.readouterr()
    workflow, status = skill["run"](
        parse(
            [
                "call",
                import_operation,
                *team_args,
                "--body",
                str(metadata),
                "--graph-file",
                str(native_file),
            ]
        )
    )
    assert status == 0 and workflow["format"] == "ui"
    assert "从 ComfyUI 导出 API JSON" in capsys.readouterr().err

    api_graph = {"1": {"class_type": "KSampler", "inputs": {"seed": 18446744073709551615}}}
    native_file.write_text(json.dumps(api_graph), encoding="utf-8")
    version, status = skill["run"](
        parse(
            ["call", update_operation, *team_args, workflow["id"], "--graph-file", str(native_file)]
        )
    )
    assert status == 0 and version["format"] == "api"
    assert version["versionId"] != workflow["versionId"]

    for record, graph in ((workflow, editor), (version, api_graph)):
        download = tmp_path / f"{record['versionId']}.json"
        _, status = skill["run"](
            parse(
                [
                    "call",
                    "workflow.download",
                    workflow["id"],
                    *workspace,
                    "--query",
                    f"version_id={record['versionId']}",
                    "--out",
                    str(download),
                ]
            )
        )
        assert status == 0 and json.loads(download.read_bytes()) == graph


@pytest.mark.parametrize("client_name", ["codex", "claude-code"])
def test_installed_skill_generates_and_replays_official_tasks(skill_server, tmp_path, client_name):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, client_name)
    parser = skill["parser"]()

    def run(*args):
        value, status = skill["run"](parser.parse_args(["--language", "en", *args]))
        assert status == 0
        return value

    register(web, OWNER)
    web.post(
        "/api/v1/workflows",
        params={"initialize": True},
        headers=AUTH,
        json=upload_body(SEEDREAM),
    ).raise_for_status()
    client = skill["Client"](address, "en")
    client.login("skill-user", "test-password-long", register=True)
    assert run("machines")["items"] == []
    (workflow,) = run("workflows", "--search", "Seedream")["items"]
    assert workflow["format"] == "service"
    workflow_id, version_id = workflow["id"], workflow["versionId"]
    for args in (["form", workflow_id], ["form", workflow_id, "personal-machine", "--service"]):
        with pytest.raises(SystemExit) as usage:
            parser.parse_args(args)
        assert usage.value.code == 2
    args = ("form", workflow_id, "--service", "--version", version_id)
    form = run(*args)
    assert "machineId" not in form and form == run(
        "call", "workflow.service-inputs", workflow_id, "--query", f"version_id={version_id}"
    )
    image = tmp_path / "reference.png"
    image.write_bytes(image_bytes())
    prompt = "Draw a lighthouse at dusk"
    inputs = {"prompt": prompt, "reference_1": {"assetId": run("upload", str(image))["id"]}}
    plan = tmp_path / "official-task.json"
    submission = {
        "workflowId": workflow_id,
        "versionId": version_id,
        "inputValues": inputs,
        "inputSchemaHash": form["schemaHash"],
        "idempotencyKey": str(uuid4()),
    }
    plan.write_text(json.dumps(submission))
    (task,) = run("submit", str(plan))["tasks"]
    assert task["worker"]["kind"] == "official" and task["machineId"] is None
    assert run("progress", task["id"])["status"] == "queued"

    def provider(request):
        if request.url.path.endswith("/uploadMedia"):
            return httpx.Response(200, json={"url": "https://cdn.example/reference.png"})
        if request.method == "POST":
            return httpx.Response(200, json={"data": {"id": "test-prediction"}})
        return httpx.Response(
            200,
            json={"data": {"status": "completed", "outputs": ["https://cdn.example/result.png"]}},
        )

    async def generate():
        async with (
            Platform(address, TOKEN) as platform,
            httpx.AsyncClient(
                base_url=ATLAS_ROOT, transport=httpx.MockTransport(provider)
            ) as atlas,
            httpx.AsyncClient(
                transport=httpx.MockTransport(
                    lambda _: httpx.Response(
                        200, content=image.read_bytes(), headers={"Content-Type": "image/png"}
                    )
                )
            ) as downloads,
        ):
            assert await Runner(platform, Atlas(atlas), downloads).run_once()

    asyncio.run(generate())
    assert run("progress", task["id"])["status"] == "succeeded"
    (execution,) = run("results", task["id"])["executions"]
    artifact = execution["artifacts"][0]["id"]
    work = client.request(
        "POST",
        "/works",
        {
            "id": str(uuid4()),
            "executionId": execution["id"],
            "title": "Lighthouse",
            "artifactIds": [artifact],
            "coverArtifactId": artifact,
            "shareAssets": True,
        },
        csrf=client.csrf(),
    )
    for source, field, record, reference in (
        ("--from-execution", "sourceExecutionId", execution, inputs["reference_1"]),
        ("--from-work", "sourceWorkId", work, work["inputValues"]["reference_1"]),
    ):
        replay = run(*args, source, record["id"])
        defaults = {field["id"]: field["default"] for field in replay["fields"]}
        assert defaults["prompt"] == prompt and defaults["reference_1"] == reference
        assert defaults["reference_2"] is None
        plan.write_text(
            json.dumps(
                {
                    **submission,
                    field: record["id"],
                    "inputValues": {"prompt": prompt, "reference_1": reference},
                    "inputSchemaHash": replay["schemaHash"],
                    "idempotencyKey": str(uuid4()),
                }
            )
        )
        (rerun,) = run("submit", str(plan))["tasks"]
        assert (
            rerun[field] == record["id"]
            and rerun["worker"]["kind"] == "official"
            and rerun["status"] == "queued"
        )


def test_installed_skill_updates_profile_and_downloads_avatar(skill_server, tmp_path):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")

    run = skill_runner(skill, tmp_path)

    credentials = {"username": "摄影账号", "password": "test-only-password"}
    skill["Client"](address).login(**credentials, register=True)
    nickname = tmp_path / "profile.json"
    nickname.write_text(json.dumps({"nickname": "摄影师"}), encoding="utf-8")
    assert run("call", "account.nickname", "--body", str(nickname))["nickname"] == "摄影师"
    image = tmp_path / "avatar.png"
    image.write_bytes(image_bytes())
    saved = run("call", "account.avatar-upload", "--body", str(image))
    profile = run("call", "author.get", credentials["username"])
    assert profile["avatarUrl"] == saved["avatarUrl"]
    _, user_id, _, version = profile["avatarUrl"].rsplit("/", 3)
    download = tmp_path / "avatar.webp"
    assert run("call", "author.avatar", user_id, version, "--out", str(download)) == {
        "path": str(download.resolve())
    }
    assert download.read_bytes().startswith(b"RIFF")
    assert run("call", "account.avatar-remove")["avatarUrl"] is None


def test_installed_skill_distinguishes_temporary_uploads_and_saved_text(skill_server, tmp_path):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")
    run = skill_runner(skill, tmp_path)
    skill["Client"](address).login("asset-owner", "local-test-password", register=True)
    image = tmp_path / "cover.png"
    image.write_bytes(image_bytes())
    cover = run("upload", str(image), "--no-save-on-submit")
    reference = run("upload", str(image))
    assert cover["id"] != reference["id"]
    assert run("call", "asset.list")["items"] == []
    text = tmp_path / "场景.txt"
    text.write_text("海边的早晨", encoding="utf-8")
    saved = run("upload", str(text), "--save-to-library")
    assert run("call", "asset.list", "--query", "kind=text")["items"] == [saved]


def test_installed_skill_recovers_account_without_session(skill_server, tmp_path, monkeypatch):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")
    run = skill_runner(skill, tmp_path)
    sent = Queue()
    monkeypatch.setattr(auth, "send_mail", lambda settings, to, subject, body, html: sent.put(body))
    credentials = register(web, "recovery-owner")
    email = "owner@example.com"
    web.put(
        "/api/v1/auth/email", json={"email": email, "password": credentials["password"]}
    ).raise_for_status()
    token = re.search(r"/confirm-email\?token=(\S+)", sent.get(timeout=5))[1]
    assert run("account")["user"] is None
    with pytest.raises(skill["ClientError"]) as denied:
        run("call", "account.nickname", body={"nickname": "访客"})
    assert denied.value.status == 401
    run("call", "account.email-confirm", body={"token": token})
    run("call", "account.password-reset", body={"email": email})
    token = re.search(r"/reset-password\?token=(\S+)", sent.get(timeout=5))[1]
    reset = {"token": token, "password": "test-replacement-password"}
    run("call", "account.password-reset-confirm", body=reset)
    assert run("account")["user"] is None
    user = skill["Client"](address).login(credentials["username"], reset["password"])
    assert user["email"] == email


def test_installed_skill_tracks_team_tasks_in_the_selected_space(skill_server, tmp_path):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")
    run = skill_runner(skill, tmp_path)
    skill["Client"](address).login(**register(web, "studio-owner"))
    team = run("call", "team.create", body={"name": "Studio"})["id"]
    scope = ["--workspace-team", team]
    query = ["--query", f"workspace_team={team}"]
    first, second = tmp_path / "team.json", tmp_path / "rotated.json"
    machine = run("machine-create", "工作机", *scope, "--out", str(first))["machine"]
    mid = machine["id"]
    assert run("machines")["items"] == []
    assert run("machines", *scope)["defaultMachineId"] == mid
    run("machine-rotate", mid, *scope, "--out", str(second))
    key = json.loads(second.read_bytes())["apiKey"]
    assert key != json.loads(first.read_bytes())["apiKey"]
    with httpx.Client(
        base_url=address, headers={"Authorization": "Bearer " + key}, trust_env=False
    ) as worker:
        report_inventory(worker, result_catalog())
        graph = {
            "1": {"class_type": "LoadImage", "inputs": {"image": "reference.png"}},
            "2": {"class_type": "SaveImage", "inputs": {"images": ["1", 0]}},
        }
        flow = run("call", "team.import-workflow", team, body={"name": "团队图像", "graph": graph})
        project = run("call", "project.create", *query, body={"name": "样片"})
        listing = ["workflows", "--scope", "mine", *scope, "--project-id", project["id"]]
        assert run(*listing)["items"] == []
        run("call", "project.link-material", project["id"], "workflows", flow["id"], *query)
        assert run(*listing)["items"][0]["id"] == flow["id"]
        image = tmp_path / "reference.png"
        image.write_bytes(image_bytes())
        reference = run("upload", str(image), *scope, "--no-save-on-submit")
        form = run("form", flow["id"], mid, *scope)
        field = next(f["id"] for f in form["fields"] if f["kind"] == "image")
        plan = tmp_path / "plan.json"
        plan.write_text(
            json.dumps(
                {
                    "workflowId": flow["id"],
                    "versionId": flow["versionId"],
                    "machineId": mid,
                    "inputSchemaHash": form["schemaHash"],
                    "idempotencyKey": str(uuid4()),
                    "inputValues": {field: {"assetId": reference["id"]}},
                }
            )
        )
        task = run("submit", str(plan), *scope)["tasks"][0]["id"]
        assert run("call", "asset.list", *query)["items"] == []
        assert run("progress", task, *scope, "--include-takeover-history")["status"] == "queued"
        claim = claim_body()
        assert worker.post("/api/v1/worker/claim", json=claim).json()["task"]["id"] == task
        execution, artifacts = run_group(web, worker, task, claim["leaseSecret"], members=1)
    assert run("progress", task, *scope)["status"] == "succeeded"
    (result,) = run("results", task, *scope)["executions"]
    assert result["id"] == execution["id"] and result["artifacts"][0]["id"] == artifacts[0]["id"]
    assert run("results", task)["executions"] == []
    assert run(*listing, "--output-kind", "video")["items"] == []
    assert run(*listing, "--output-kind", "image")["items"][0]["id"] == flow["id"]
    run("call", "workflow.publish", flow["id"], *query)
    run("call", "team.set-profile-visibility", team, body={"public": True})
    assert run("workflows", "--public-team-id", team)["items"][0]["id"] == flow["id"]
    assert run("workflows", "--public-team-id", str(uuid4()))["items"] == []
    assert run("workflows", "--author", "missing-author")["items"] == []


def test_installed_skill_submits_real_tasks_and_reads_private_results(
    skill_server, tmp_path, graph
):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")

    def run(*args):
        return skill["run"](skill["parser"]().parse_args(args))

    credentials = {"username": "artist", "password": "test-only-password"}
    registered = web.post("/api/v1/auth/register", json=credentials)
    assert registered.status_code == 201
    web.headers["X-CSRF-Token"] = registered.json()["csrfToken"]
    machine = web.post("/api/v1/machines", json={"name": "工作机"}).json()
    machine_id = machine["machine"]["id"]
    workflow = web.post("/api/v1/workflows", json={"name": "原片", "graph": graph}).json()
    workflow_id = workflow["id"]
    version_id = workflow["versionId"]

    assert not run("workflows", "--search", workflow["name"])[0]["items"]
    client = skill["Client"](address)
    assert client.login(**credentials)["username"] == credentials["username"]
    if os.name == "posix":
        assert client.session_file.stat().st_mode & 0o777 == 0o600
    assert run("account")[0] == {"server": address, "user": registered.json()["user"]}
    assert (
        run("workflows", "--scope", "mine", "--search", "原片")[0]["items"][0]["id"] == workflow_id
    )
    assert run("machines")[0]["items"][0]["id"] == machine_id

    with httpx.Client(
        base_url=address, headers={"Authorization": "Bearer " + machine["apiKey"]}, trust_env=False
    ) as worker:
        report_inventory(worker)
        form, status = run("form", workflow_id, machine_id, "--version", version_id)
        assert status == 0 and not form["issues"]
        text_id = next(field["id"] for field in form["fields"] if field["inputName"] == "text")

        image = tmp_path / "参考图.png"
        image.write_bytes(image_bytes())
        upload_id = str(uuid4())
        assert run("upload", str(image), "--asset-id", upload_id)[0]["id"] == upload_id
        assert run("upload", str(image), "--asset-id", upload_id)[0]["id"] == upload_id
        assert run("call", "asset.list")[0]["items"] == []
        tools, status = run("call", "workflow.image-tools")
        assert status == 0 and {tool["key"] for tool in tools} == {
            "qwen-inpaint",
            "qwen-outpaint",
        }
        encoded = tmp_path / "参考图.jpeg"
        _, status = run(
            "call",
            "asset.encoded-image",
            upload_id,
            "--query",
            "content_type=image/jpeg",
            "--out",
            str(encoded),
        )
        assert status == 0 and encoded.read_bytes().startswith(b"\xff\xd8")
        pinned, status = run("upload", str(image), "--asset-id", upload_id, "--save-to-library")
        assert status == 0 and pinned["savedAt"] is not None
        assert run(
            "call",
            "asset.list",
            "--query",
            "content_types=image/png",
            "--query",
            "content_types=audio/flac",
        )[0]["items"] == [pinned]

        tasks = [
            {
                "workflowId": workflow_id,
                "versionId": version_id,
                "machineId": machine_id,
                "executionCount": 1,
                "inputValues": {text_id: prompt},
                "inputSchemaHash": form["schemaHash"],
                "idempotencyKey": str(uuid4()),
            }
            for prompt in ("窗边日光", "暖色夜景", "阴天街景")
        ]
        pending = tmp_path / "tasks.json"
        invalid = {**tasks[1], "inputSchemaHash": "0" * 64}
        pending.write_text(json.dumps([tasks[0], invalid, tasks[2]]))
        partial, status = run("submit", str(pending))
        task_id = partial["tasks"][0]["id"]
        assert status == 1
        assert partial["stoppedAt"]["index"] == 1
        assert partial["stoppedAt"]["httpStatus"] == 409
        assert partial["remaining"] == 1
        assert run("progress", task_id)[0]["status"] == "queued"
        assert run("results", task_id)[0]["executions"] == []

        pending.write_text(json.dumps(tasks))
        accepted, status = run("submit", str(pending))
        assert status == 0 and accepted["tasks"][0]["id"] == task_id
        assert len(web.get("/api/v1/tasks").json()["items"]) == len(tasks)
        assert run("submit", str(pending)) == (accepted, 0)

        claim = claim_body()
        claimed = worker.post("/api/v1/worker/claim", json=claim).json()
        assert claimed["task"]["id"] == task_id
        _, artifacts = run_group(web, worker, task_id, claim["leaseSecret"], members=1)
        assert run("progress", task_id)[0]["status"] == "succeeded"
        result = run("results", task_id)[0]["executions"][0]["artifacts"][0]
        assert result["id"] == artifacts[0]["id"]
        assert httpx.get(result["url"], trust_env=False).status_code == 404
        download = tmp_path / "生成图.png"
        assert run("download", result["id"], str(download))[0]["path"] == str(download.resolve())
        assert download.read_bytes() == image_bytes()
        assert run("call", "artifact.inpaint-targets", result["id"]) == ([], 0)
        assert not run("workflows", "--scope", "mine", "--inpaint-artifact", result["id"])[0][
            "items"
        ]
        assert run("call", "artifact.use-as-input", result["id"])[0]["id"] == upload_id
        team_id = web.post("/api/v1/teams", json={"name": "创作组"}).raise_for_status().json()["id"]
        copied = run("call", "team.copy-workflow", team_id, workflow_id)[0]
        assert run("workflow-link", copied["id"], "--workspace-team", team_id)[0] == {
            "url": address + copied["sharePath"],
            "published": False,
        }
        with pytest.raises(skill["ClientError"]) as wrong_space:
            run("form", workflow_id, machine_id, "--workspace-team", team_id)
        assert wrong_space.value.status == 404
        pending.write_text(json.dumps({**tasks[0], "idempotencyKey": str(uuid4())}))
        rejected, status = run("submit", str(pending), "--workspace-team", team_id)
        assert status == 1 and rejected["stoppedAt"]["httpStatus"] == 404
        assert run("call", "artifact.save-to-library", result["id"]) == (pinned, 0)
        assert run("call", "asset.remove-from-library", upload_id) == ({}, 0)
        assert run("call", "asset.list")[0]["items"] == []

    run("logout")
    assert not client.session_file.exists()
    assert client.session()["user"] is None
    assert web.get("/api/v1/auth/session").json()["user"] == registered.json()["user"]
    with pytest.raises(skill["ClientError"], match="请先登录"):
        run("progress", task_id)


def test_installed_skill_manages_workflows_tasks_and_works(
    skill_server, tmp_path, graph, monkeypatch, capsys
):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")

    run = skill_runner(skill, tmp_path)

    def call_with_body(operation, *ids, body, language="zh"):
        return run("--language", language, "call", operation, *ids, body=body)

    with monkeypatch.context() as patch:
        patch.setattr(sys.stdin, "isatty", lambda: True)
        patch.setattr("builtins.input", lambda _prompt: "skill-manager")
        patch.setitem(
            skill["interactive_login"].__globals__, "getpass", lambda _prompt: "local-test-password"
        )
        assert run("register")["user"]["username"] == "skill-manager"

    tv = call_with_body("tv.create", body={"name": "故事板"})
    saved = call_with_body(
        "tv.save",
        tv["id"],
        body={
            "name": tv["name"],
            "description": "场景参考",
            "revision": tv["revision"],
            "graph": tv["graph"],
        },
    )
    assert saved["revision"] == tv["revision"] + 1
    assert run("call", "tv.get", tv["id"])["description"] == "场景参考"

    config_path = tmp_path / "worker.json"
    machine = run("machine-create", "工作机", "--out", str(config_path))
    machine_id = machine["machine"]["id"]
    worker_config = json.loads(config_path.read_text(encoding="utf-8"))
    assert "apiKey" not in machine and worker_config["apiKey"] not in json.dumps(machine)
    assert worker_config["serverUrl"] == address
    if os.name == "posix":
        assert config_path.stat().st_mode & 0o777 == 0o600

    workflow = call_with_body(
        "workflow.import", body={"name": "原名", "category": "image", "graph": graph}
    )
    assert workflow["format"] == "api"
    assert not capsys.readouterr().err
    editor = call_with_body(
        "workflow.import",
        body={
            "name": "编辑器原图",
            "graph": {
                "version": 0.4,
                "nodes": [{"id": 1, "type": "SaveImage"}],
                "links": [],
            },
        },
    )
    assert editor["format"] == "ui"
    assert "从 ComfyUI 导出 API JSON" in capsys.readouterr().err
    run("call", "workflow.delete", editor["id"])
    workflow_id = workflow["id"]
    version_id = workflow["versionId"]
    assert (
        call_with_body("workflow.update", workflow_id, body={"name": "测试片"})["name"] == "测试片"
    )
    assert run("workflow-link", workflow_id) == {
        "url": f"{address}/workflows/{workflow_id}?version={version_id}&workspace_owner={workflow['owner']}",
        "published": False,
    }
    english = call_with_body(
        "workflow.import",
        body={"name": "Portrait", "category": "image", "graph": graph},
        language="en",
    )
    assert run("call", "workflow.get", english["id"])["name"] == "Portrait"
    assert run("--language", "en", "workflow-link", english["id"]) == {
        "url": address + english["sharePath"],
        "published": False,
    }
    run("--language", "en", "call", "workflow.delete", english["id"])
    index = tmp_path / "index.json"
    additional_groups = (
        ("Node Basics", "node_basics"),
        ("Product & Ads", "product_ads"),
        ("Character & Fashion", "character_fashion"),
        ("Brand & Design", "brand_design"),
    )
    index.write_text(
        json.dumps(
            [
                {
                    "title": "Vector",
                    "type": "image",
                    "templates": [{"name": "vector-example", "title": "矢量模板"}],
                },
                *[
                    {"title": group, "templates": [{"name": category, "title": group}]}
                    for group, category in additional_groups
                ],
            ]
        ),
        encoding="utf-8",
    )
    official_graph = tmp_path / "official.api.json"
    official_graph.write_text(json.dumps(graph), encoding="utf-8")
    for group, category in additional_groups:
        imported = run("import-template", str(index), category, str(official_graph))
        assert (imported["name"], imported["category"]) == (group, category)
        recategorized = run("classify-template", str(index), category, workflow_id)
        assert (recategorized["versionId"], recategorized["category"]) == (version_id, category)
        run("call", "workflow.delete", imported["id"])
    imported = run("import-template", str(index), "vector-example", str(official_graph))
    assert (imported["name"], imported["category"]) == ("矢量模板", "vector")
    classified = run("classify-template", str(index), "vector-example", workflow_id)
    assert (classified["id"], classified["versionId"], classified["category"]) == (
        workflow_id,
        version_id,
        "vector",
    )
    run("call", "workflow.delete", imported["id"])
    run("call", "workflow.favorite", workflow_id)
    assert run("call", "workspace.favorites")["favoriteIds"] == [workflow_id]
    assert (
        run("workflows", "--scope", "favorites", "--category", "vector", "--sort", "popular")[
            "items"
        ][0]["id"]
        == workflow_id
    )
    run("call", "workflow.unfavorite", workflow_id)
    exported = tmp_path / "workflow.json"
    run("call", "workflow.graph", workflow_id, "--out", str(exported))
    assert json.loads(exported.read_text(encoding="utf-8")) == graph

    with httpx.Client(
        base_url=address,
        headers={"Authorization": "Bearer " + worker_config["apiKey"]},
        trust_env=False,
    ) as worker:
        report_inventory(worker)
        fields = run("form", workflow_id, machine_id, "--version", version_id)["fields"]
        text_id = next(field["id"] for field in fields if field["inputName"] == "text")
        layout = [{"fieldId": text_id, "section": "advanced", "displayName": "画面描述"}]
        saved = call_with_body(
            "workflow.set-layout",
            workflow_id,
            version_id,
            body={"machineId": machine_id, "parameterLayout": layout},
        )
        assert saved[0]["displayName"] == "画面描述"
        current_form = run("form", workflow_id, machine_id, "--version", version_id)
        assert current_form["parameterLayout"][0]["section"] == "advanced"
        job = {
            "workflowId": workflow_id,
            "versionId": version_id,
            "machineId": machine_id,
            "inputSchemaHash": current_form["schemaHash"],
            "inputValues": {text_id: "测试提示词"},
            "idempotencyKey": str(uuid4()),
        }
        plan = tmp_path / "plan.json"
        plan.write_text(json.dumps(job))
        queued = run("submit", str(plan))["tasks"][0]
        assert run("call", "task.cancel", queued["id"])["status"] == "cancelled"
        run("call", "task.delete", queued["id"])
        assert not run("call", "task.list")["items"]

        replay_plan = {**job, "idempotencyKey": str(uuid4())}
        plan.write_text(json.dumps(replay_plan))
        task_id = run("submit", str(plan))["tasks"][0]["id"]
        assert run("call", "task.graph", task_id) == graph
        claim = claim_body()
        assert worker.post("/api/v1/worker/claim", json=claim).json()["task"]["id"] == task_id
        execution, outputs = run_group(web, worker, task_id, claim["leaseSecret"], members=2)
        first, second = (item["id"] for item in outputs)
    assert run("call", "workflow.publish", workflow_id)["published"]
    work_body = {
        "id": str(uuid4()),
        "executionId": execution["id"],
        "title": "测试作品",
        "artifactIds": [first],
        "coverArtifactId": first,
        "shareParameters": True,
    }
    work = call_with_body("work.publish", body=work_body)
    assert work["category"] == "vector"
    assert run("call", "work.list", "--query", "category=vector")["items"][0]["id"] == work["id"]
    assert not run("call", "work.list", "--query", "category=image")["items"]
    assert call_with_body("work.publish", body=work_body)["id"] == work["id"]
    assert run("call", "work.artifacts", work["id"])["items"][0]["id"] == first
    replay = run("call", "work.replay", work["id"])
    replay_form = run(
        "form",
        workflow_id,
        machine_id,
        "--version",
        replay["workflow"]["versionId"],
        "--from-work",
        replay["sourceWorkId"],
    )
    assert (
        next(field["default"] for field in replay_form["fields"] if field["id"] == text_id)
        == "测试提示词"
    )
    assert (
        httpx.get(f"{address}/api/v1/artifacts/{second}/file", trust_env=False).status_code == 404
    )
    run("call", "work.unpublish", work["id"])
    assert not run("call", "work.get", work["id"])["published"]
    run("call", "work.delete", work["id"])
    run("call", "artifact.delete", first)
    assert (
        run("call", "artifact.list", "--query", f"execution_id={execution['id']}")["items"][0]["id"]
        == second
    )
    run("call", "execution.delete-artifacts", execution["id"])
    assert not run("results", task_id)["executions"]
    run("call", "workflow.delete", workflow_id)
    assert not run("workflows", "--scope", "mine")["items"]


def test_official_reference_inputs_are_pinned_and_bound(skill_server, tmp_path, monkeypatch):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")
    client = skill["Client"](address)
    client.login("template-owner", "local-test-password", register=True)
    machine = client.request("POST", "/machines", {"name": "素材"}, csrf=client.csrf())
    graph = {
        "4": {"class_type": "LoadImage", "inputs": {"image": "reference.png"}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["4", 0]}},
    }
    workflow = client.request(
        "POST", "/workflows", {"name": "示例", "graph": graph}, csrf=client.csrf()
    )
    catalog = {
        "nodes": {
            "LoadImage": {"inputs": {"image": {"kind": "image"}}},
            "SaveImage": {"outputNode": True},
        }
    }
    with httpx.Client(
        base_url=address, headers={"Authorization": "Bearer " + machine["apiKey"]}, trust_env=False
    ) as worker:
        report_inventory(worker, catalog)
    revision = "a" * 40
    source = {
        "file": "reference.png",
        "nodeId": 4,
        "nodeType": "LoadImage",
        "mediaType": "image",
        "sourceRevision": revision,
    }
    index = tmp_path / "index.json"
    index_data = [
        {"title": "Image", "templates": [{"name": "example", "io": {"inputs": [source]}}]}
    ]
    index.write_text(json.dumps(index_data), encoding="utf-8")
    original = skill["open_response"]
    requested = []
    pixels = image_bytes()

    def open_response(opener, request):
        if request.full_url.startswith("https://raw.githubusercontent.com/"):
            requested.append(request.full_url)
            response = BytesIO(pixels)
            response.headers = {"Content-Length": str(len(pixels))}
            return response
        return original(opener, request)

    monkeypatch.setitem(
        skill["prepare_template_materials"].__globals__, "open_response", open_response
    )
    command = ["template-inputs", str(index), "example", workflow["id"], machine["machine"]["id"]]
    fallback_revision = "b" * 40
    args = skill["parser"]().parse_args([*command, "--source-revision", fallback_revision])
    prepared, status = skill["run"](args)
    assert status == 0
    assert requested == [
        f"https://raw.githubusercontent.com/Comfy-Org/workflow_templates/{revision}/input/reference.png"
    ]
    task = client.request(
        "POST", "/tasks", {**prepared, "idempotencyKey": str(uuid4())}, csrf=client.csrf()
    )
    assert task["status"] == "queued" and task["inputValues"] == prepared["inputValues"]
    source.pop("sourceRevision")
    index.write_text(json.dumps(index_data), encoding="utf-8")
    with pytest.raises(skill["ClientError"], match="reference.png.*sourceRevision"):
        skill["run"](skill["parser"]().parse_args(command))
    with pytest.raises(skill["ClientError"], match=r"--source-revision.*40"):
        skill["run"](skill["parser"]().parse_args([*command, "--source-revision", "main"]))
    assert len(requested) == 1
    supplied, status = skill["run"](args)
    assert status == 0 and supplied == prepared  # 相同的文件字节复用已保存的素材。
    assert requested[1] == (
        f"https://raw.githubusercontent.com/Comfy-Org/workflow_templates/"
        f"{fallback_revision}/input/reference.png"
    )


def test_skill_preserves_machine_key_until_new_configuration_can_be_saved(skill_server, tmp_path):
    address, home, web = skill_server
    skill = installed_skill(web, address, home, tmp_path, "codex")

    def run(*args):
        return skill["run"](skill["parser"]().parse_args(args))[0]

    credentials = {"username": "machine-owner", "password": "local-test-password"}
    assert web.post("/api/v1/auth/register", json=credentials).status_code == 201
    skill["Client"](address).login(**credentials)
    first = tmp_path / "worker.json"
    machine = run("machine-create", "工作机", "--out", str(first))["machine"]
    previous_key = json.loads(first.read_text())["apiKey"]
    machine_id = machine["id"]
    with pytest.raises(FileExistsError):
        run("machine-rotate", machine_id, "--out", str(first))
    assert run("machines")["items"][0]["keyPrefix"] == machine["keyPrefix"]

    second = tmp_path / "rotated.json"
    updated = run("machine-rotate", machine_id, "--out", str(second))
    current_key = json.loads(second.read_text())["apiKey"]
    assert previous_key != current_key
    assert current_key not in json.dumps(updated)
    endpoint = f"{address}/api/v1/worker/catalog"
    assert (
        httpx.put(
            endpoint,
            headers={"Authorization": "Bearer " + previous_key},
            json=CATALOG,
            trust_env=False,
        ).status_code
        == 401
    )
    assert (
        httpx.put(
            endpoint,
            headers={"Authorization": "Bearer " + current_key},
            json=CATALOG,
            trust_env=False,
        ).status_code
        == 200
    )
    run("call", "machine.set-default", machine_id)
    assert run("machines")["defaultMachineId"] == machine_id
    assert run("call", "machine.revoke", machine_id)["revoked"]
    assert run("machines")["defaultMachineId"] is None
    run("call", "machine.delete", machine_id)
    assert machine_id not in {item["id"] for item in run("machines")["items"]}
