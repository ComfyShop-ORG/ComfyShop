"""工作机的连接策略、可移植的工作流能力和执行适配器。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, Protocol

import httpx

from . import TaskStage


@dataclass(frozen=True)
class Source:
    reference: str
    graph: dict
    catalog: dict = field(default_factory=dict)
    catalog_limited: bool = False
    # 这些绑定可以省略上传，此时沿用供应商原有的输入。
    optional_assets: tuple[tuple[str, str], ...] = ()


class ExecutionAdapter(Protocol):
    async def prepare(self, job: dict, assets: dict[str, Path]) -> None: ...
    async def submit(self, index: int) -> str: ...
    async def poll(self, remote_id: str) -> TaskStage | list: ...
    async def download(
        self, item: dict, path: Path, index: int, *, max_bytes: int
    ) -> tuple[str, str, str]:
        """按领取时的大小上限下载，返回文件名、输出节点和 SHA-256。"""
        ...


class SubmissionRejected(ValueError):
    """供应商在创建计费任务前已明确拒绝该请求。"""


@dataclass(frozen=True)
class WorkerDefinition:
    kind: str
    label: str
    connection: Literal["machine", "account", "platform"]
    form: Literal["nodes", "fields"]
    executor: Callable[[httpx.AsyncClient, dict], ExecutionAdapter] | None = None
    sites: dict[str, str] = field(default_factory=dict)
    load_reference: Callable[[str, str, str], Awaitable[Source]] | None = None
    cancel: Callable[[str, str, str], Awaitable[None]] | None = None
    output_kinds: tuple[str, ...] = ("image", "video", "audio", "3d")
    input_kinds: tuple[str, ...] = (
        "string",
        "integer",
        "number",
        "boolean",
        "choice",
        "image",
        "video",
        "audio",
        "3d",
    )
    adapters: tuple[str, ...] = ()
    tracks_takeover: bool = False
    output_node: str | None = None

    @property
    def service(self) -> bool:
        return self.connection != "machine"


PERSONAL = WorkerDefinition("comfyui", "ComfyUI", "machine", "nodes")
OFFICIAL = WorkerDefinition(
    "official",
    "ComfyShop",
    "platform",
    "fields",
    tracks_takeover=True,
    output_node="official",
    output_kinds=("image", "video", "audio", "3d", "text"),
)
