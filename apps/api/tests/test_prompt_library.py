import pytest
from fastapi.testclient import TestClient
from test_team_spaces import API, add_member, item_ids
from test_workspace_sharing import ORIGIN, register_account

PROMPTS = f"{API}/prompts"
BODY = {"name": "  日光  ", "content": "{{人物}}看向窗外，保留 100% 的自然光。", "category": "摄影"}


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_prompt_library_filters_and_usage(client):
    assert client.get(PROMPTS).status_code == 401
    register_account(client, "prompt-owner")
    assert client.post(PROMPTS, json={**BODY, "content": "  "}).status_code == 422
    assert client.post(PROMPTS, json={**BODY, "official": True}).status_code == 422
    first = client.post(PROMPTS, json=BODY).raise_for_status().json()
    second = (
        client.post(PROMPTS, json={"name": "夜景", "content": "夜色"}).raise_for_status().json()
    )
    assert first["name"] == "日光" and not first["official"]
    assert item_ids(client.get(PROMPTS, params={"search": "%"})) == {first["id"]}
    assert item_ids(client.get(PROMPTS, params={"category": "摄影"})) == {first["id"]}
    page = client.get(PROMPTS, params={"limit": 1}).raise_for_status().json()
    assert page["categories"] == ["摄影"] and page["nextCursor"]
    assert item_ids(client.get(PROMPTS, params={"cursor": page["nextCursor"]})) == {
        first["id"],
        second["id"],
    } - {page["items"][0]["id"]}
    official = (
        client.get(PROMPTS, params={"source": "official"}).raise_for_status().json()["items"][0]
    )
    assert official["official"] and official["content"]
    path = f"{PROMPTS}/{official['id']}"
    assert client.put(path, json=BODY).status_code == 404
    assert client.delete(path).status_code == 404
    assert client.put(f"{path}/favorite", json={"favorite": True}).status_code == 204
    assert item_ids(client.get(PROMPTS, params={"source": "favorites"})) == {official["id"]}
    used = {"ids": [first["id"], official["id"]]}
    for _ in range(2):
        assert client.post(f"{PROMPTS}/use", json=used).status_code == 204
    assert item_ids(client.get(PROMPTS, params={"source": "recent"})) == set(used["ids"])
    assert client.put(f"{path}/favorite", json={"favorite": False}).status_code == 204
    assert not item_ids(client.get(PROMPTS, params={"source": "favorites"}))
    assert client.delete(f"{PROMPTS}/{first['id']}").status_code == 204
    assert (
        client.post(f"{PROMPTS}/use", json={"ids": [second["id"], first["id"]]}).status_code == 404
    )
    assert item_ids(client.get(PROMPTS, params={"source": "recent"})) == {official["id"]}
    assert client.put(f"{PROMPTS}/{first['id']}", json=BODY).status_code == 404


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_prompt_library_team_boundaries(client):
    owner_id = register_account(client, "prompt-owner")
    team_id = client.post(f"{API}/teams", json={"name": "创作组"}).raise_for_status().json()["id"]
    team = f"{API}/teams/{team_id}"
    scope = {"workspace_team": team_id}
    member = TestClient(client.app, headers={"Origin": ORIGIN})
    register_account(member, "prompt-reader")
    personal = client.post(PROMPTS, json=BODY).raise_for_status().json()["id"]
    shared = client.post(PROMPTS, json=BODY, params=scope).raise_for_status().json()["id"]
    assert member.get(PROMPTS, params=scope).status_code == 404
    assert add_member(client, team, "prompt-reader", "reader").status_code == 204
    assert item_ids(member.get(PROMPTS, params=scope)) == {shared}
    assert member.post(PROMPTS, json=BODY, params=scope).status_code == 403
    assert member.put(f"{PROMPTS}/{shared}", json=BODY, params=scope).status_code == 403
    assert client.put(f"{API}/workspace/shares/by-name/prompt-reader").status_code == 204
    assert member.get(PROMPTS, params={"workspace_owner": owner_id}).status_code == 403
    assert member.post(f"{PROMPTS}/use", params=scope, json={"ids": [personal]}).status_code == 404
    assert client.delete(f"{PROMPTS}/{shared}").status_code == 404
    assert (
        member.put(
            f"{PROMPTS}/{shared}/favorite", json={"favorite": True}, params=scope
        ).status_code
        == 204
    )
    assert not item_ids(client.get(PROMPTS, params={**scope, "source": "favorites"}))
    assert item_ids(member.get(PROMPTS, params={**scope, "source": "favorites"})) == {shared}
    official = next(iter(item_ids(client.get(PROMPTS, params={"source": "official"}))))
    assert member.post(f"{PROMPTS}/use", params=scope, json={"ids": [official]}).status_code == 204
    assert not item_ids(member.get(PROMPTS, params={"source": "recent"}))
    assert not item_ids(client.get(PROMPTS, params={**scope, "source": "recent"}))
    assert add_member(client, team, "prompt-reader", "editor").status_code == 204
    edit = member.put(f"{PROMPTS}/{shared}", json={**BODY, "name": "团队修改"}, params=scope)
    assert edit.raise_for_status().json()["favorite"]
    assert member.delete(f"{PROMPTS}/{shared}", params=scope).status_code == 403
    assert client.delete(f"{PROMPTS}/{shared}", params=scope).status_code == 204
    events = (
        client.get(f"{team}/events", params={"category": "prompt"})
        .raise_for_status()
        .json()["items"]
    )
    assert [(e["action"], e["actorUsername"], e["target"]) for e in events] == [
        ("prompt.deleted", "prompt-owner", "团队修改"),
        ("prompt.updated", "prompt-reader", "团队修改"),
        ("prompt.created", "prompt-owner", "团队修改"),
    ]
    assert not item_ids(member.get(PROMPTS, params={**scope, "source": "favorites"}))
