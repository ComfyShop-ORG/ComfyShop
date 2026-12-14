"""检查跨空间搜索的权限、首屏计数与后续游标。"""

import pytest
from fastapi.testclient import TestClient
from helpers import publish_image_workflow
from test_team_spaces import add_member
from test_workspace_sharing import ORIGIN, create_workflow, register_account, upload_picture


def test_search_lists_public_workflows_but_skips_internal_image_tools(authenticated):
    workflow_id = publish_image_workflow(authenticated, "Qwen 扩图")
    for reader in (TestClient(authenticated.app), authenticated):
        page = reader.get("/api/v1/search", params={"search": "Qwen", "limit": 1})
        data = page.raise_for_status().json()
        assert data["total"] == 1 and data["nextCursor"] is None
        assert [row["item"]["id"] for row in data["items"]] == [workflow_id]


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_search_follows_read_access(authenticated, graph):
    owner = authenticated
    owner_account = owner.get("/api/v1/auth/session").raise_for_status().json()["user"]
    viewer = TestClient(owner.app, headers={"Origin": ORIGIN})
    viewer_id = register_account(viewer, "search-viewer")
    stranger = TestClient(owner.app, headers={"Origin": ORIGIN})
    register_account(stranger, "search-stranger")
    guest = TestClient(owner.app)

    personal = viewer.post("/api/v1/projects", json={"name": "Orchid"}).raise_for_status().json()
    shared = create_workflow(owner, graph, "Orchid 共享工作流")
    owner.put("/api/v1/workspace/shares/by-name/search-viewer").raise_for_status()
    create_workflow(stranger, graph, "Orchid 无权读取")
    upload_picture(viewer, "Orchid 临时附件.png", "red")

    team = owner.post("/api/v1/teams", json={"name": "设计团队"}).raise_for_status().json()
    team_path = f"/api/v1/teams/{team['id']}"
    add_member(owner, team_path, "search-viewer", "reader").raise_for_status()
    params = {"workspace_team": team["id"]}
    canvas = owner.post("/api/v1/tvs", params=params, json={"name": "Orchid 团队画布"})
    canvas = canvas.raise_for_status().json()
    archived = owner.post("/api/v1/projects", params=params, json={"name": "Orchid 已归档"})
    archived_id = archived.raise_for_status().json()["id"]
    owner.put(
        f"/api/v1/projects/{archived_id}/archive", params=params, json={"archived": True}
    ).raise_for_status()

    path = "/api/v1/search"
    first = viewer.get(path, params={"search": "orchid", "limit": 2}).raise_for_status().json()
    assert first["total"] == 3 and first["nextCursor"]
    assert first["items"][0]["item"]["id"] == personal["id"]
    second = (
        viewer.get(path, params={"search": "orchid", "limit": 2, "cursor": first["nextCursor"]})
        .raise_for_status()
        .json()
    )
    assert second["nextCursor"] is None and second["total"] is None
    sources = {match["item"]["id"]: match["source"] for match in first["items"] + second["items"]}
    assert sources == {
        personal["id"]: {"kind": "personal", "id": viewer_id, "name": None},
        shared["id"]: {
            "kind": "shared",
            "id": owner_account["id"],
            "name": owner_account["username"],
        },
        canvas["id"]: {"kind": "team", "id": team["id"], "name": team["name"]},
    }
    assert (
        guest.get(path, params={"search": "orchid", **params}).raise_for_status().json()["total"]
        == 0
    )
    assert viewer.get(path, params={"search": "orchid", "cursor": "bad"}).status_code == 422

    owner.delete(f"/api/v1/workspace/shares/{viewer_id}").raise_for_status()
    owner.delete(team_path).raise_for_status()
    fresh = viewer.get(path, params={"search": "orchid"}).raise_for_status().json()
    assert fresh["total"] == 1 and fresh["items"][0]["item"]["id"] == personal["id"]
