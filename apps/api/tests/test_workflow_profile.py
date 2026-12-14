def test_description_author_filter_and_favorite_count(authenticated, graph):
    client = authenticated
    workflow = client.post("/api/v1/workflows", json={"name": "简介", "graph": graph}).json()
    assert workflow["description"] == "" and workflow["popularity"] == 0
    described = client.patch(
        f"/api/v1/workflows/{workflow['id']}", json={"description": "  生成自然光人像  "}
    ).json()
    assert described["description"] == "生成自然光人像"
    assert client.put(f"/api/v1/workflows/{workflow['id']}/favorite").status_code == 204
    detail = client.get(f"/api/v1/workflows/{workflow['id']}").json()
    assert (detail["popularity"], detail["runs"]) == (1, 0)

    def mine(author):
        page = client.get("/api/v1/workflows", params={"scope": "mine", "author": author})
        return [item["id"] for item in page.json()["items"]]

    assert mine("owner") == [workflow["id"]] and mine("someone-else") == []
    cleared = client.patch(f"/api/v1/workflows/{workflow['id']}", json={"description": ""})
    assert cleared.json()["description"] == ""


def test_official_categories_are_saved_and_filtered(authenticated, graph):
    client = authenticated
    categories = (
        "image",
        "image_tool",
        "video",
        "video_tool",
        "audio",
        "3d",
        "vector",
        "llm",
        "node_basics",
        "product_ads",
        "character_fashion",
        "brand_design",
    )
    workflow_ids = {}
    for category in categories:
        response = client.post(
            "/api/v1/workflows", json={"name": category, "category": category, "graph": graph}
        )
        assert response.status_code == 201, response.text
        assert response.json()["category"] == category
        workflow_ids[category] = response.json()["id"]

    def filtered(category):
        response = client.get("/api/v1/workflows", params={"scope": "mine", "category": category})
        assert response.status_code == 200, response.text
        return {item["id"] for item in response.json()["items"]}

    for category, workflow_id in workflow_ids.items():
        assert filtered(category) == {workflow_id}
    for path in ("/api/v1/workflows", "/api/v1/works"):
        assert client.get(path, params={"category": "tool"}).status_code == 422
    invalid = {"name": "旧分类", "graph": graph, "category": "tool"}
    assert client.post("/api/v1/workflows", json=invalid).status_code == 422
    assert (
        client.patch(
            f"/api/v1/workflows/{workflow_ids['image']}", json={"category": "tool"}
        ).status_code
        == 422
    )
    revised = client.patch(f"/api/v1/workflows/{workflow_ids['image']}", json={"category": "llm"})
    assert revised.status_code == 200, revised.text
    assert filtered("llm") == {workflow_ids["image"], workflow_ids["llm"]}


def test_pinned_opening_version_survives_new_drafts_and_can_follow_latest(authenticated, graph):
    client = authenticated
    url = "/api/v1/workflows"
    flow = client.post(url, json={"name": "版本", "graph": graph}).raise_for_status().json()
    path = f"{url}/{flow['id']}"
    first = flow["versionId"]
    other = client.post(url, json={"name": "另一工作流", "graph": graph}).raise_for_status().json()
    assert client.patch(path, json={"defaultVersionId": other["versionId"]}).status_code == 404
    client.patch(path, json={"defaultVersionId": first}).raise_for_status()
    node = next(iter(graph))
    graph[node]["_meta"] = {"title": "更新"}
    second = client.patch(path, json={"graph": graph}).raise_for_status().json()["versionId"]
    assert second != first
    assert client.get(path + "/versions").json()["currentVersionId"] == second
    assert client.get(path + "/versions").json()["defaultVersionId"] == first
    assert client.get(path).json()["versionId"] == first
    page = client.get(url, params={"scope": "mine"}).json()
    assert next(item for item in page["items"] if item["id"] == flow["id"])["versionId"] == first
    assert client.get(path, params={"version_id": second}).json()["versionId"] == second
    client.patch(path, json={"defaultVersionId": None}).raise_for_status()
    assert client.get(path).json()["versionId"] == second


def test_popular_orders_by_distinct_users_and_return_days(authenticated, graph):
    from fastapi.testclient import TestClient
    from helpers import sync_machine, task_body
    from sqlalchemy import select
    from sqlalchemy.orm import Session
    from test_workspace_sharing import register_account

    from comfyshop_api.models import Execution, Status, Task, now_ms
    from comfyshop_api.services.workflow_catalog import workflow_usage_scores

    client = authenticated
    url = "/api/v1/workflows"
    day = 86_400_000
    today = now_ms() // day * day
    team_id = client.post("/api/v1/teams", json={"name": "复用"}).raise_for_status().json()["id"]

    member = TestClient(client.app, headers={"Origin": "http://testserver"})
    register_account(member, "runner")
    for actor, scope in ((client, {"workspace_team": team_id}), (member, {})):
        machine = actor.post("/api/v1/machines", params=scope, json={"name": "工作机"})
        sync_machine(actor, machine.raise_for_status().json())

    def submit(flow, days_ago, *, team=None, success=True, actor=client):
        body = task_body(actor, flow, team_id=team)
        scope = {"workspace_team": team} if team else {}
        task_id = (
            actor.post("/api/v1/tasks", params=scope, json=body).raise_for_status().json()["id"]
        )
        with Session(client.app.state.engine) as db:
            task = db.get(Task, task_id)
            task.created_at = today - days_ago * day
            execution = db.scalar(select(Execution).where(Execution.task_id == task.id))
            execution.status = Status.SUCCEEDED if success else Status.FAILED
            execution.updated_at = task.created_at
            db.commit()

    def published(name):
        flow = client.post(url, json={"name": name, "graph": graph}).raise_for_status().json()
        submit(flow, 5)
        client.post(f"{url}/{flow['id']}/publish", json={}).raise_for_status()
        return flow

    reused, once, favorite, unused = map(published, ("跨天", "单日", "收藏", "试跑"))
    submit(reused, 2)
    submit(reused, 1, team=team_id)
    submit(reused, 0)
    submit(once, 1)
    submit(once, 1, team=team_id)
    submit(once, 2, success=False)
    submit(once, 31)
    submit(once, 0, actor=member)
    client.put(f"{url}/{favorite['id']}/favorite").raise_for_status()

    with Session(client.app.state.engine) as db:
        scores = workflow_usage_scores(now_ms())
        assert dict(db.execute(select(scores)).tuples().all()) == {reused["id"]: 3, once["id"]: 2}

    params = {"sort": "popular", "limit": 1, "author": "owner"}
    for flow in (reused, once, favorite, unused):
        page = client.get(url, params=params).raise_for_status().json()
        assert [item["id"] for item in page["items"]] == [flow["id"]]
        params["cursor"] = page["nextCursor"]
    assert params["cursor"] is None
