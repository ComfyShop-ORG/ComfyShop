"""按冻结图的节点和选项，用工作机已同步的目录判断能否领取。"""

from collections.abc import Sequence

from comfyshop_worker_protocol.catalog import same_catalog_choice
from comfyshop_worker_protocol.definition import PERSONAL
from fastapi import HTTPException

from comfyshop_api.core.i18n import msg
from comfyshop_api.models import Machine, TaskAsset


def dispatch_requirements(
    graph: dict, machine: Machine | None, team_id: str | None, assets: Sequence[TaskAsset]
) -> dict:
    if team_id is None or machine is None or machine.worker_kind != PERSONAL.kind:
        raise HTTPException(422, msg("task.teamAutomaticAssignmentOnly"))
    nodes = {node["class_type"] for node in graph.values()}
    catalog = machine.catalog
    if not nodes <= catalog.keys():
        raise HTTPException(409, msg("task.automaticAssignmentNeedsCatalog"))
    choices = []
    bound_assets = {(asset.node_id, asset.input_name) for asset in assets}
    for node_id, node in graph.items():
        kind = node["class_type"]
        inputs = catalog[kind].get("inputs", {})
        for field, value in node["inputs"].items():
            parameter = inputs.get(field)
            if (node_id, field) in bound_assets:
                continue
            # 早期目录省略没有可选模型的字段，无法确认的字符串可能是模型名。
            if parameter is None and isinstance(value, str):
                raise HTTPException(409, msg("task.automaticAssignmentUnknownInput", kind, field))
            if (
                parameter is not None
                and parameter.get("kind") == "choice"
                and type(value) in {str, int, float, bool}
            ):
                choices.append([kind, field, value])
    return {"nodes": sorted(nodes), "choices": choices}


def matches_dispatch(machine: Machine, requirements: dict) -> bool:
    catalog = machine.catalog
    nodes = machine.capabilities.get("nodes")
    required_nodes = set(requirements["nodes"])
    if not required_nodes <= catalog.keys():
        return False
    if nodes is not None and not required_nodes <= set(nodes):
        return False
    for kind, field, value in requirements["choices"]:
        parameter = catalog[kind].get("inputs", {}).get(field, {})
        if parameter.get("kind") != "choice" or not any(
            same_catalog_choice(value, choice) for choice in parameter.get("choices", ())
        ):
            return False
    return True
