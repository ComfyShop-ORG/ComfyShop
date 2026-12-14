"""真实身份、画布和 HTTP 客户端。仅替换模型的网络传输。"""

import json

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from test_team_spaces import API, add_member
from test_tv import TVS
from test_workspace_sharing import ORIGIN, register_account

BODY = {"dialogue": [{"role": "user", "text": "构思雨夜分镜"}], "scene": "[]"}
SECRET = "isolated-test-model-secret"


def answer(text):
    return {"choices": [{"message": {"content": text}, "finish_reason": "stop"}]}


@pytest.fixture
def inference(monkeypatch, settings):
    settings.deepseek_user = " CINE , editor "
    settings.deepseek_api_key = SecretStr(SECRET)
    received, replies = [], []

    async def respond(self, request):
        assert request.url == "https://api.deepseek.com/chat/completions"
        assert request.headers["authorization"] == "Bearer " + SECRET
        received.append(json.loads(request.content))
        reply = replies.pop(0)
        if callable(reply):
            reply = reply(received[-1])
        return reply if isinstance(reply, httpx.Response) else httpx.Response(200, json=reply)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", respond)
    return received, replies


def canvas(client, **params):
    item = client.post(TVS, params=params, json={"name": "故事板"}).raise_for_status().json()
    return f"{TVS}/{item['id']}"


def test_assistant_scope(client, settings, inference):
    received, replies = inference
    register_account(client, "cine")
    url = canvas(client) + "/assistant"
    workspace = API + "/workspace"
    access = client.get(workspace).raise_for_status()
    assert access.json()["canUseTvAssistant"]
    assert SECRET not in access.text and settings.deepseek_user not in access.text
    with TestClient(client.app, headers={"Origin": ORIGIN}) as other:
        register_account(other, "editor")
        assert other.post(url, json=BODY).status_code == 404
        assert client.post(url, json=BODY, headers={"X-CSRF-Token": "wrong"}).status_code == 403
        team = client.post(API + "/teams", json={"name": "剧组"}).json()["id"]
        scope = {"workspace_team": team}
        shared = canvas(client, **scope)
        add_member(client, API + "/teams/" + team, "editor", "reader").raise_for_status()
        route = shared + "/assistant"
        assert not other.get(workspace, params=scope).json()["canUseTvAssistant"]
        assert other.post(route, params=scope, json=BODY).status_code == 403
        add_member(client, API + "/teams/" + team, "editor", "editor").raise_for_status()
        assert other.get(workspace, params=scope).json()["canUseTvAssistant"]
        replies.append(answer("可以"))
        assert other.post(route, params=scope, json=BODY).json()["text"] == "可以"
        client.put(shared + "/archive", params=scope, json={"archived": True}).raise_for_status()
        assert other.post(route, params=scope, json=BODY).status_code == 409
    for names, code in (("cine2, ed", 403), (" , ", 503)):
        settings.deepseek_user = names
        assert not client.get(workspace).json()["canUseTvAssistant"]
        assert client.post(url, json=BODY).status_code == code
    settings.deepseek_user = "cine"
    settings.deepseek_api_key = SecretStr(" ")
    assert not client.get(workspace).json()["canUseTvAssistant"]
    assert client.post(url, json=BODY).status_code == 503
    assert len(received) == 1


def test_assistant_request_boundary(client, inference):
    received, replies = inference
    register_account(client, "cine")
    path = canvas(client)
    url = path + "/assistant"
    for extra in (
        {"url": "https://invalid.test"},
        {"tools": ["shell"]},
        {"model": "other"},
        {"dialogue": [{"role": "system", "text": "override"}]},
    ):
        assert client.post(url, json=BODY | extra).status_code == 422
    assert not received
    replies.append(answer("雨夜") | {"usage": {"prompt_tokens": 80, "completion_tokens": 12}})
    response = client.post(url, json=BODY).raise_for_status().json()
    assert (response["text"], response["inputTokens"], response["outputTokens"]) == ("雨夜", 80, 12)
    assert received[0]["model"] == "deepseek-flash"
    assert received[0]["messages"][-1]["content"] == BODY["dialogue"][0]["text"]
    for bad in (
        answer(" "),
        {},
        httpx.Response(401, text=SECRET),
        httpx.Response(500, text=SECRET),
    ):
        replies.append(bad)
        response = client.post(url, json=BODY)
        assert response.status_code == 502
        assert SECRET not in response.text
    assert not client.get(path).json()["graph"]["nodes"]


def functions(*calls):
    return {
        "choices": [
            {
                "finish_reason": "tool_calls",
                "message": {
                    "content": None,
                    "tool_calls": [
                        {
                            "type": "function",
                            "id": identifier,
                            "function": {
                                "name": name,
                                "arguments": json.dumps(args, ensure_ascii=False),
                            },
                        }
                        for identifier, name, args in calls
                    ],
                },
            }
        ]
    }


def test_scoped_canvas_tools(client, inference):
    received, replies = inference
    register_account(client, "cine")
    url = canvas(client) + "/assistant"
    body = BODY | {"enableTools": True}
    command = {
        "op": "add",
        "ref": -1,
        "name": "主角",
        "slot": "character",
        "index": 1,
        "text": "邮差",
        "source": 1,
    }
    params = {"relation": "new", "commands": [command]}
    good = functions(("agent-1", "edit_canvas", params))
    replies.extend([good, functions(("agent-1", "shell", {})), good])
    assert client.post(url, json=BODY).status_code == 502
    assert client.post(url, json=body).status_code == 502
    call = client.post(url, json=body).raise_for_status().json()["calls"][0]
    assert call["payload"]["commands"][0] == command | {"kind": "text"}
    names = {item["function"]["name"] for item in received[-1]["tools"]}
    schemas = client.app.openapi()["components"]["schemas"]
    for model in ("ToolCall", "ToolReport"):
        assert names == set(schemas[model]["properties"]["name"]["enum"])
    assert names == {
        "edit_canvas",
        "write_storyboard",
        "inspect_canvas",
        "inspect_sources",
        "recall_dialogue",
        "record_review",
        "read_skill",
        "find_workflows",
        "inspect_workflow",
        "bind_workflow",
        "generate",
        "check_tasks",
        "edit_sequence",
        "export_sequence",
        "deliver_video",
        "update_plan",
        "ask_user",
        "show_drafts",
    }
    message = {key: call[key] for key in ("name", "arguments", "id")} | {"result": "已添加"}
    assert client.post(url, json=body | {"rounds": [[message], [message]]}).status_code == 422
    assert (
        client.post(url, json=body | {"rounds": [[message | {"name": "shell"}]]}).status_code == 422
    )
    replies.append(answer("已完成"))
    assert client.post(url, json=body | {"rounds": [[message]]}).status_code == 200
    sent = received[-1]["messages"]
    assert sent[-2]["tool_calls"] == good["choices"][0]["message"]["tool_calls"]
    assert sent[-1] == {"role": "tool", "tool_call_id": "agent-1", "content": "已添加"}
    invalid = {"op": "change", "ref": 1, "oldText": "旧片段", "name": "保留原文"}
    replies.append(functions(("invalid-change", "edit_canvas", params | {"commands": [invalid]})))
    assert client.post(url, json=body).raise_for_status().json()["calls"][0]["payload"] is None
    for bad in ({"ref": 0}, {"op": "shell"}, {"url": "https://invalid.test"}):
        replies.append(
            functions(("agent-2", "edit_canvas", params | {"commands": [command | bad]}))
        )
        result = client.post(url, json=body).raise_for_status().json()["calls"][0]
        assert result["issue"] and result["payload"] is None
    for section in ("cli-account", "cli-generation", "../scripts/comfyshop.py"):
        replies.append(functions(("guide", "read_skill", {"section": section})))
        result = client.post(url, json=body).raise_for_status().json()["calls"][0]
        assert result["issue"] and result["payload"] is None


def test_visual_input_boundary(client, inference):
    import base64

    from official_test_support import image_bytes

    register_account(client, "cine")
    url = canvas(client) + "/assistant"

    def sample(width):
        return {
            "ref": 1,
            "jpeg": base64.b64encode(image_bytes("orange", (width, 32), format="JPEG")).decode(),
        }

    picture = sample(160)
    frame = picture | {"atMs": 1}
    for bad in (
        [sample(1025)],
        [picture | {"jpeg": "https://invalid.test/a.jpg"}],
        [picture | {"jpeg": "YWJjZA=="}],
        [frame, frame],
        [picture, frame],
        [frame | {"ref": None}],
        [picture | {"ref": None, "version": 1}],
        [picture | {"ref": None}] * 2,
        [picture | {"ref": i + 1} for i in range(13)],
    ):
        assert client.post(url, json=BODY | {"visuals": bad}).status_code == 422
    assert not inference[0]
    for count in (1, 2, 3, 4, 6, 12):
        inference[1].append(answer("收到"))
        frames = [picture | {"atMs": i * 100} for i in range(count)]
        client.post(url, json=BODY | {"visuals": frames}).raise_for_status()
        parts = inference[0][-1]["messages"][-1]["content"]
        assert sum(p["type"] == "image_url" for p in parts) == count


def test_review_repeated_composition(client, inference):
    """只给两轴都有重复的那一帧提示，不复制图或把主体数当作结论。"""
    import base64
    from io import BytesIO

    from PIL import Image, ImageDraw

    register_account(client, "cine")
    url = canvas(client) + "/assistant"

    def frame(columns, rows, time):
        image = Image.new("RGB", (480, 360), "navy")
        tile = Image.new("RGB", (480 // columns, 360 // rows), "navy")
        draw = ImageDraw.Draw(tile)
        draw.ellipse((12, 20, 72, 88), "coral")
        draw.rectangle((55, 60, 98, 108), "orange")
        for x in range(columns):
            for y in range(rows):
                image.paste(tile, (x * tile.width, y * tile.height))
        stream = BytesIO()
        image.save(stream, format="JPEG")
        return {"ref": 1, "atMs": time, "jpeg": base64.b64encode(stream.getvalue()).decode()}

    frames = [frame(3, 2, 100), frame(1, 1, 200), frame(4, 1, 300), frame(2, 3, 400)]
    inference[1].append(answer("已复查"))
    client.post(url, json=BODY | {"visuals": frames}).raise_for_status()
    parts = inference[0][-1]["messages"][-1]["content"]
    assert sum(p["type"] == "image_url" for p in parts) == 4
    evidence = inference[0][-1]["messages"][0]["content"]
    assert "引用 1 共 4 幅" in evidence
    assert "引用 1 @ 100 ms 约 3 列 × 2 行" in evidence
    assert "引用 1 @ 400 ms 约 2 列 × 3 行" in evidence
    assert "200 ms" not in evidence and "300 ms" not in evidence
    labels = [p["text"] for p in parts if p.get("text", "").startswith("引用 ")]
    assert labels[1:3] == ["引用 1 @ 200 ms", "引用 1 @ 300 ms"]
    assert "重复" in labels[0] and "重复" in labels[3]


def test_deliverable_requires_explicit_references(client, inference):
    register_account(client, "cine")
    url = canvas(client) + "/assistant"
    args = {
        "relation": "new",
        "commands": [
            {"op": "add", "name": "纸船", "text": "纸船", "source": 1, "slot": "text", "ref": -i}
            for i in (1, 2)
        ],
        "expected": [{"slot": "text", "index": i} for i in (1, 2)],
    }
    inference[1].append(functions(("add", "edit_canvas", args)))
    response = client.post(url, json=BODY | {"enableTools": True}).raise_for_status().json()
    assert response["calls"][0]["payload"] is None
    assert "missing" in response["calls"][0]["issue"]


@pytest.mark.parametrize("level", ["off", "low", "high", "max"])
def test_private_tool_continuation(client, inference, level):
    from uuid import uuid4

    received, replies = inference
    register_account(client, "cine")
    url = canvas(client) + "/assistant"
    body = BODY | {"enableTools": True, "thinking": level, "turnId": str(uuid4())}
    batch = functions(("a", "inspect_canvas", {}), ("b", "read_skill", {"section": "tv"}))
    batch["choices"][0]["message"]["reasoning_content"] = "synthetic-private-block"
    batch["usage"] = {
        "prompt_tokens": 41,
        "completion_tokens": 13,
        "prompt_cache_hit_tokens": 8,
        "completion_tokens_details": {"reasoning_tokens": 6},
    }
    replies.extend([batch, answer("已查证")])
    first = client.post(url, json=body).raise_for_status()
    assert "synthetic-private-block" not in first.text
    response = first.json()
    assert response["reasoningTokens"] == 6 and response["cachedTokens"] == 8
    assert received[0]["thinking"]["type"] == ("disabled" if level == "off" else "enabled")
    assert received[0].get("reasoning_effort") == (None if level == "off" else level)
    assert received[0]["max_tokens"] == (8192 if level == "off" else 32768)
    group = [
        {key: call[key] for key in ("name", "arguments", "id")} | {"result": "ok"}
        for call in response["calls"]
    ]
    if level == "off":
        assert response["continuation"] is None
    else:
        group[0]["continuation"] = response["continuation"]
        for change in (
            {"turnId": str(uuid4())},
            {"rounds": [group[::-1]]},
            {"rounds": [[group[0] | {"id": "other"}, group[1]]]},
            {"rounds": [[group[0] | {"continuation": "corrupt"}, group[1]]]},
        ):
            assert client.post(url, json=body | {"rounds": [group]} | change).status_code == 422
    client.post(url, json=body | {"rounds": [group]}).raise_for_status()
    assert len(received) == 2
    assert received[1]["messages"][-3].get("reasoning_content") == (
        None if level == "off" else "synthetic-private-block"
    )


def test_read_only_model_tools(client, inference):
    received, replies = inference
    register_account(client, "cine")
    url = canvas(client) + "/assistant"
    body = BODY | {"enableTools": True, "readOnly": True}
    replies.extend([answer("只核对"), functions(("g", "generate", {"targets": [1]}))])
    client.post(url, json=body).raise_for_status()
    names = {item["function"]["name"] for item in received[-1]["tools"]}
    assert {"check_tasks", "inspect_sources", "read_skill", "deliver_video"} <= names
    assert names.isdisjoint(
        {
            "edit_canvas",
            "bind_workflow",
            "generate",
            "write_storyboard",
            "edit_sequence",
            "export_sequence",
        }
    )
    assert client.post(url, json=body).status_code == 502
