"""TV 模型可用的工具。相同的模型用于上游参数声明、回包校验和浏览器契约。"""

import json
from typing import Annotated, Any, Literal, Self

from pydantic import Field, ValidationError, model_validator

from comfyshop_api.schemas import DTO, MAX_TEXT_INPUT_LENGTH, TvCoordinate, TvName
from comfyshop_api.services.inputs import MAX_SAFE_INTEGER

Ref = Annotated[int, Field(strict=True, ge=-100)]
Targets = Annotated[list[Ref], Field(min_length=1)] | Literal["selection", "all"]
Ordinal = Annotated[int, Field(strict=True, ge=1)]


class TvDeliverable(DTO):
    source: Ref | None
    slot: Annotated[str, Field(min_length=1, max_length=80, pattern=r"\S")]
    index: Ordinal


class AddNode(TvDeliverable):
    op: Literal["add"]
    kind: Literal["text", "image", "video", "audio", "sequence"] = "text"
    ref: int = Field(strict=True, ge=-100, le=-1)
    name: TvName
    text: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_INPUT_LENGTH)


class ModifyNode(DTO):
    op: Literal["change"]
    ref: Ref
    old_text: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_INPUT_LENGTH)
    name: TvName | None = None
    text: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_INPUT_LENGTH)

    @model_validator(mode="after")
    def check_replacement(self) -> Self:
        if self.old_text is not None and not (self.text and self.text.strip()):
            raise ValueError("missing_replacement")
        return self


class SelectOutput(DTO):
    op: Literal["select_output"]
    ref: Ordinal
    version: Ordinal
    output: Ordinal = 1


class MoveNode(DTO):
    op: Literal["move"]
    ref: Ref
    x: TvCoordinate
    y: TvCoordinate


class WireNodes(DTO):
    op: Literal["connect", "disconnect"]
    source: Ref
    target: Ref


class AlignNodes(DTO):
    op: Literal["align"]
    targets: Targets
    alignment: Literal[
        "left",
        "right",
        "top",
        "bottom",
        "horizontalCenter",
        "verticalCenter",
        "horizontalSpacing",
        "verticalSpacing",
    ]


class Layout(DTO):
    mode: Literal["horizontal", "branches", "rows", "comparison", "vertical", "grid", "column"]
    spacing: Literal["compact", "standard", "spacious"] = "standard"
    columns: int | None = Field(default=None, ge=1)
    fit_text: bool = False


class ArrangeNodes(Layout):
    op: Literal["arrange"]
    targets: Targets | Annotated[list[TvName], Field(min_length=1)]


class TidyNodes(DTO):
    op: Literal["tidy"]
    targets: list[Ref] = Field(min_length=1, max_length=64)
    fit_text: bool = False
    reserve_right: int = Field(default=0, ge=0, le=6000)
    reserve_below: int = Field(default=0, ge=0, le=6000)


class GroupNodes(DTO):
    op: Literal["group"]
    targets: Targets
    name: TvName


class RemoveNodes(DTO):
    op: Literal["ungroup", "remove"]
    targets: Targets


TvCommand = Annotated[
    AddNode
    | ModifyNode
    | SelectOutput
    | MoveNode
    | WireNodes
    | AlignNodes
    | ArrangeNodes
    | TidyNodes
    | GroupNodes
    | RemoveNodes,
    Field(discriminator="op"),
]


class Room(DTO):
    width: int = Field(ge=1, le=6000)
    height: int = Field(ge=1, le=6000)
    near: Ordinal | None = None


class CanvasRead(DTO):
    tool: Literal["inspect_canvas"]
    offset: int | None = Field(default=None, ge=0)
    focus: list[Ordinal] | None = Field(default=None, min_length=1, max_length=64)
    room: Room | None = None
    preview: (
        list[Annotated[MoveNode | AlignNodes | ArrangeNodes | TidyNodes, Field(discriminator="op")]]
        | None
    ) = Field(default=None, min_length=1, max_length=64)


class SampleRange(DTO):
    start_ms: int = Field(default=0, ge=0)
    end_ms: int = Field(gt=0)
    samples: int = Field(default=4, ge=1, le=12)


class InspectSources(DTO):
    depth: int = Field(default=1, ge=0, le=5)
    output: Ordinal | None = None
    at_ms: list[Annotated[int, Field(ge=0)]] = Field(default_factory=list, max_length=12)
    interval: SampleRange | None = None
    audio: bool = False
    transcribe: bool = False
    language: str | None = Field(default=None, min_length=2, max_length=32)
    lip_motion: bool = False
    tool: Literal["inspect_sources"]
    targets: list[Ordinal] = Field(min_length=1, max_length=16)
    versions: list[Ordinal] = Field(default_factory=list, max_length=6)
    visuals: bool = False
    request_access: bool = False
    replace_visuals: bool = False

    @model_validator(mode="after")
    def check_samples(self) -> Self:
        if self.interval and (self.at_ms or self.interval.end_ms <= self.interval.start_ms):
            raise ValueError("invalid_sample_range")
        if len(self.at_ms) != len(set(self.at_ms)):
            raise ValueError("duplicate_sample")
        return self


class RecallDialogue(DTO):
    tool: Literal["recall_dialogue"]
    start: int = Field(ge=1)
    count: int = Field(default=4, ge=1, le=8)
    offset: int = Field(default=0, ge=0, le=32768)


class CanvasEdit(DTO):
    tool: Literal["edit_canvas"]
    relation: Literal["new", "resume", "correct", "variant"]
    expected: list[TvDeliverable] = Field(default_factory=list, max_length=100)
    commands: list[TvCommand] = Field(min_length=1, max_length=100)


class StoryShot(DTO):
    name: str | None = Field(default=None, min_length=1, max_length=54)
    text: str = Field(min_length=1, max_length=MAX_TEXT_INPUT_LENGTH)
    first: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_INPUT_LENGTH)
    last: str | None = Field(default=None, min_length=1, max_length=MAX_TEXT_INPUT_LENGTH)


class WriteStoryboard(DTO):
    tool: Literal["write_storyboard"]
    source: Ordinal
    count: int | None = Field(default=None, strict=True, ge=1, le=32)
    relation: Literal["new", "resume", "variant"] = "new"
    scope: Literal["tree", "all"] = "tree"
    layout: Layout | None = None
    shots: list[StoryShot] = Field(min_length=1, max_length=32)

    @model_validator(mode="after")
    def complete_shots(self) -> Self:
        if (self.count is not None and self.count != len(self.shots)) or any(
            value is not None and not value.strip()
            for shot in self.shots
            for value in (shot.name, shot.text, shot.first, shot.last)
        ):
            raise ValueError("incomplete_storyboard")
        return self


class RecordReview(DTO):
    output: Ordinal | None = None
    tool: Literal["record_review"]
    target: Ordinal
    version: Ordinal | None = None
    note: str = Field(min_length=1, max_length=2000)


class SkillRead(DTO):
    tool: Literal["read_skill"]
    section: Literal[
        "tv",
        "generation",
        "creation",
        "screenwriting",
        "storyboard",
        "shot-analysis",
        "character-studio",
        "visual",
        "sound",
        "editing",
    ]


class WorkflowSearch(DTO):
    scope: Literal["catalog", "mine", "public", "favorites", "defaults", "history"] = "catalog"
    tool: Literal["find_workflows"]
    search: str = Field(default="", max_length=120)
    kind: Literal["image", "video", "text", "audio", "any"] = "any"
    page: int = Field(default=1, ge=1, le=10)


class WorkflowInspect(DTO):
    tool: Literal["inspect_workflow"]
    option: Ordinal | None = None
    target: Ordinal | None = None
    machine: Ordinal | None = None
    choices_for: str | None = Field(default=None, max_length=256)

    @model_validator(mode="after")
    def validate_target(self) -> Self:
        if not (self.option or self.target) or (
            self.choices_for is not None and not self.choices_for.strip()
        ):
            raise ValueError("specify_workflow_or_bound_target")
        return self


class FieldBinding(DTO):
    field: str = Field(min_length=1, max_length=256)
    source: Ordinal


class WorkflowTarget(DTO):
    new_index: Ordinal | None = None
    append_prompt: bool = False
    target: Ordinal | None = None
    source: Ordinal | None = None
    name: TvName | None = None
    kind: Literal["image", "video", "text", "audio"] | None = None
    bindings: list[FieldBinding] = Field(default_factory=list, max_length=64)
    values: dict[str, str | int | float | bool | None] = Field(default_factory=dict, max_length=128)
    references: dict[str, dict[str, Ordinal]] = Field(default_factory=dict, max_length=16)

    @model_validator(mode="after")
    def check_new_target(self) -> Self:
        if self.new_index and self.target:
            raise ValueError("choose_target_or_new_index")
        return self


class WorkflowBind(DTO):
    tool: Literal["bind_workflow"]
    option: Ordinal
    targets: list[WorkflowTarget] = Field(min_length=1, max_length=32)


class Generate(DTO):
    tool: Literal["generate"]
    allow_unlisted: bool = False
    wait_for_outputs: bool = False
    targets: list[Ordinal] = Field(min_length=1, max_length=32)
    mode: Literal["submit", "retry_failed", "variant"] = "submit"


class CheckTasks(DTO):
    tool: Literal["check_tasks"]
    wait_for_outputs: bool = False
    targets: list[Ordinal] = Field(default_factory=list, max_length=32)


class TimelineClip(DTO):
    source: Ordinal
    start_ms: int = Field(default=0, ge=0, le=86_400_000)
    duration_ms: int = Field(ge=100, le=86_400_000)


class EditSequence(DTO):
    tool: Literal["edit_sequence"]
    target: Ordinal | None = None
    name: TvName | None = None
    index: Ordinal = 1
    clips: list[TimelineClip] = Field(min_length=1, max_length=128)


class TimedLayer(DTO):
    at_ms: int = Field(default=0, ge=0, le=86_400_000)
    duration_ms: int = Field(ge=50, le=86_400_000)


class MediaLayer(TimedLayer):
    source: Ordinal
    start_ms: int = Field(default=0, ge=0, le=86_400_000)


class MixTrack(MediaLayer):
    gain: float = Field(default=1, gt=0, le=2)


class PictureLayer(MediaLayer):
    x: float = Field(default=0, ge=0, lt=1)
    y: float = Field(default=0, ge=0, lt=1)
    width: float = Field(default=0.3, gt=0, le=1)
    opacity: float = Field(default=1, gt=0, le=1)


class Caption(TimedLayer):
    text: str = Field(min_length=1, max_length=160, pattern=r"\S")
    position: Literal["top", "center", "bottom"] = "bottom"


class DeliverVideo(DTO):
    tool: Literal["deliver_video"]
    target: Ordinal
    review: bool = True


class ExportSequence(DTO):
    tool: Literal["export_sequence"]
    target: Ordinal
    duration_ms: int | None = Field(default=None, ge=100, le=86_400_000)
    ratio: str = Field(
        default="source", max_length=24, pattern=r"^(source|[0-9]+(\.[0-9]+)?:[0-9]+(\.[0-9]+)?)$"
    )
    resolution: int = Field(default=720, ge=144, le=2160)
    fps: int = Field(default=30, ge=1, le=60)
    dissolve_ms: int = Field(default=0, ge=0, le=5000)
    with_audio: bool = True
    review: bool = True
    speed: float = Field(default=1, ge=0.5, le=2)
    gain: float = Field(default=1, ge=0, le=2)
    fade_ms: int = Field(default=0, ge=0, le=5000)
    tracks: list[MixTrack] = Field(default_factory=list, max_length=16)
    overlays: list[PictureLayer] = Field(default_factory=list, max_length=8)
    captions: list[Caption] = Field(default_factory=list, max_length=256)

    @model_validator(mode="after")
    def check_layers(self) -> Self:
        if self.ratio != "source":
            width, height = map(float, self.ratio.split(":"))
            if not height or not 0.125 <= width / height <= 8:
                raise ValueError("invalid_frame_ratio")
        if self.fade_ms and self.dissolve_ms:
            raise ValueError("choose_one_transition")
        for layer in [*self.tracks, *self.overlays, *self.captions]:
            if self.duration_ms is not None and layer.at_ms + layer.duration_ms > self.duration_ms:
                raise ValueError("layer_exceeds_film")
        for overlay in self.overlays:
            if overlay.x + overlay.width > 1:
                raise ValueError("overlay_exceeds_frame")
        return self


PlanStep = Annotated[str, Field(min_length=1, max_length=140)]


class PlanUpdate(DTO):
    tool: Literal["update_plan"]
    done: list[PlanStep] = Field(default_factory=list, max_length=100)
    remaining: list[PlanStep] = Field(max_length=100)


class DecisionOption(DTO):
    label: str = Field(min_length=1, max_length=140)
    reason: str = Field(min_length=1, max_length=280)


class AskUser(DTO):
    tool: Literal["ask_user"]
    question: str = Field(min_length=1, max_length=320)
    options: list[DecisionOption] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def distinct_options(self) -> Self:
        if not self.question.strip():
            raise ValueError("question_required")
        if len({o.label.strip() for o in self.options}) != len(self.options) or not all(
            o.label.strip() and o.reason.strip() for o in self.options
        ):
            raise ValueError("distinct_choices_required")
        return self


class TextDraft(DTO):
    source: Ordinal | None = None
    name: TvName
    text: str = Field(min_length=1, max_length=MAX_TEXT_INPUT_LENGTH)


class ShowDrafts(DTO):
    tool: Literal["show_drafts"]
    drafts: list[TextDraft] = Field(min_length=1, max_length=50)


ToolInput = (
    CanvasRead
    | InspectSources
    | RecallDialogue
    | RecordReview
    | CanvasEdit
    | WriteStoryboard
    | SkillRead
    | WorkflowSearch
    | WorkflowInspect
    | WorkflowBind
    | Generate
    | CheckTasks
    | EditSequence
    | ExportSequence
    | DeliverVideo
    | PlanUpdate
    | AskUser
    | ShowDrafts
)
ToolName = Literal[
    "inspect_canvas",
    "inspect_sources",
    "recall_dialogue",
    "record_review",
    "edit_canvas",
    "write_storyboard",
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
]
TOOL_MODELS: dict[ToolName, type[ToolInput]] = {
    "inspect_canvas": CanvasRead,
    "inspect_sources": InspectSources,
    "recall_dialogue": RecallDialogue,
    "record_review": RecordReview,
    "edit_canvas": CanvasEdit,
    "write_storyboard": WriteStoryboard,
    "read_skill": SkillRead,
    "find_workflows": WorkflowSearch,
    "inspect_workflow": WorkflowInspect,
    "bind_workflow": WorkflowBind,
    "generate": Generate,
    "check_tasks": CheckTasks,
    "edit_sequence": EditSequence,
    "export_sequence": ExportSequence,
    "deliver_video": DeliverVideo,
    "update_plan": PlanUpdate,
    "ask_user": AskUser,
    "show_drafts": ShowDrafts,
}
DESCRIPTIONS: dict[ToolName, str] = {
    "update_plan": "按需展示计划。done 保留已完成步骤的原名，按实际依据更新已完成项，remaining 列待做步骤。可调整顺序或重开，排队不代表成品完成。",
    "ask_user": "信息确实不足、需要用户决策时提问。可提供有理由的候选项，推荐项放在第一位，也可自由回答。不能用于费用授权。",
    "show_drafts": "展示草稿，不写画布。纯预览不得自行落图。需要选择时可接 ask_user，按用户决定继续。",
    "inspect_canvas": "查看世界坐标、实测宽高、视野、关系与成果。space.conflicts 间距为负表示重叠，crossings 估算无共同端点的曲线交叉，wireLength 估算全图线长。大画布的 nodeCount 和 edgeCount 是全图总数，nodes 按页返回。传回 nextOffset 作为 offset 继续读取，focus 可按编号定位节点，room 可试探给定宽高的空位，near 指来源编号。preview 可传 tidy、move、align 或 arrange 的命令数组试排，返回预计变化和空间诊断，不写入。编号在本轮固定。正文和各版成品按需用 inspect_sources。",
    "inspect_sources": "binding 和 sources 是当前绑定及关联正文。history 的 sourceRefs 是提交时采用且仍在画布上的来源编号集合，parameters 为当时参数。勿凭相似文字推断来源。versions 从 1 起，省略取 selectedVersion 展示版。latestTaskVersion 为空时旧成品不代表最近任务。media 为无版本素材。member 是该成品在画布上的独立节点编号，引用时优先使用它。output 指定该版的第几个成品，默认展示项或第一项。depth 控制关联文字层数。visual 为真时预览随本轮用户消息按编号和版次附上，不在工具 JSON 内。visuals 请求图像或视频帧，视频可用 atMs 指定时间点或 interval 指定区间采样。audio 检测声能和起音。transcribe 本地试转写最多30秒，可指定 language 语言码。lipMotion 按单人面部开合与声能取样最多12秒。可用 interval 换段。转写可能误听，相关性不能证明口型同步。replacedVisuals 表示已换批，可用 replaceVisuals 主动换批。超出授权范围时 requestAccess 申请访问。",
    "recall_dialogue": "按消息编号从本对话取回早期约定、用户修正或创作建议，start 从 1 开始。超长消息按 offset 取下一段，不跨会话。",
    "read_skill": (
        "按需查阅创作子技能。creation 创意与世界观，screenwriting 剧本、人物与改稿，"
        "storyboard 分镜、表演与首尾帧，shot-analysis 参考视频拉片与镜头分析，character-studio 一句话生成整套角色造型，"
        "visual 美术、摄影、重绘与连续性，"
        "sound 声音、节奏与同步，editing 剪辑与交付，tv 画布与修订，generation 表单、版本与恢复。"
    ),
    "record_review": "保存有依据的分析、局限及修正建议。任务成品注明本轮看过的版本号。直接素材和剪辑成片在观察后省略版本。任务未齐、失败或无法观察时，可省略版本并针对本轮已查目标说明依据，勿推断画面或复述状态。",
    "find_workflows": "按 scope 查询，默认 catalog 为当前空间与公开工作流。favorites 为收藏，defaults 为 TV 默认，history 为本画布实际使用版本。返回本轮 option。connection 区分 machine 工作机与 platform 服务。",
    "inspect_workflow": "按 option 查表单或按 target 查绑定。values 是生效的显式设置，default 是默认值。machine 指定 machines 中的编号，unreachable 只能排队。unlistedChoices 提示目录缺项，choicesFor 查指定字段选项。",
    "bind_workflow": "绑定已查表单的 option。已有节点填 target，按 source 和 kind 可复用唯一匹配输出或创建。独立新目标传 newIndex，提示词可直接填入 values，无上游时省略 source。target 与 newIndex 互斥。同源同类用不同正序号，同一请求重放保留序号。同一目标的新版本用 generate。source 可按编号引用已有文字或素材，不需取得阅读权限。字段用 id 或唯一完整显示名，媒体用 bindings，参数用 values，integerAsString 用十进制字符串。references 按提示词字段映射引用名到素材编号。正向提示词须明确填写或连接，额外追加才设 appendPrompt。prompts 列实际来源与追加字数，waitingFor 列缺少成品的上游。",
    "generate": "申请向已绑定目标提交。submit 用于首次或原键续做。interrupted.tasks 中 authorized 且 inputsVerified 的 not_submitted 项已核对原键、目标、表单、输入和费用，补交不依赖重新阅读正文。已取消需用户重新授权。明确另出版本用 variant，retry_failed 仅补失败项。allowUnlisted 仅在用户明确同意尝试目录外选项时启用。waitForOutputs 可等待实际成品，仅获受理不能当成出图。",
    "deliver_video": "核对并提供指定视频节点当前 MP4 的下载链接，保留原始格式与音轨，不转码、不写入。videoFrameCount 是视频轨编码帧数，音频尾部不计入画面。默认抽帧，review=false 只核对文件。",
    "export_sequence": (
        "从顺序预览 target 合成 MP4。durationMs 可选，指定时核验变速并扣除重叠后的总时长。ratio 用 source 或宽:高，resolution 以短边档和16:9长边上限计算。speed 改主轨速度与音调，withAudio、gain 控制原声，fadeMs 每段两端淡至黑，或 dissolveMs 相邻片段画面和原声交叠，二选一。"
        "可加 tracks 配音配乐（音频或视频取声）、overlays 叠图或视频（左上 x、y 和宽度为画布比例，保持原比例，无声）、captions 字幕标题。"
        "图层按成片时间 atMs 起、持续 durationMs，source 为节点，startMs 为素材内起点。默认抽帧，review=false 可关闭。相同参数复用已导出成品。"
    ),
    "edit_sequence": "使用真实图片或视频剪辑。片段按顺序给出 source、素材内起点 startMs 和时长 durationMs，可重复引用。回执返回片段总长，交叠和变速后的目标时长在导出时核对。指定 target 时用完整片段更新。省略时按会话内 index 复用相同剪辑，另一个时间轴用新 index。保存可编辑时间轴，不导出。",
    "check_tasks": "outputs 是原任务产出的数量，resultGroup 仅描述当前分组。按目标核对真实任务和对应成品，留空取最近一轮生成目标。waitForOutputs 等待已受理任务完成，默认只查当前状态。sessionTaskCount 是本会话该目标已收到的不同任务数，重复检查不算提交。非生成节点单列在 nonTaskTargets。",
    "write_storyboard": (
        "将原稿拆成有序分镜并连线。layout 可选，省略保留现有排版。需要从左到右的分支、同一镜下子项上下对齐时可用 layout.mode=branches。每镜只需 text。指定 count 时校验总数。仅需独立帧描述时填 first 或 last，两项互相独立。"
        "source 为原稿编号，count 为镜头数，shots 按叙事顺序填写。仅明确要求排列全图时用 scope=all。"
    ),
    "edit_canvas": (
        "编辑画布。relation 用 new 新增、resume 补缺、correct 纠错或 variant 独立版本。"
        "targets 支持 selection、编号或明确要求的 all。批内依赖按序，add 用唯一负 ref，source 自动连线。"
        "kind 为节点类型，默认 text。只有文本节点填 text 且须有正文。图像、视频和音频节点的生成提示词由工作流字段或上游文本提供。slot 为用途，index 是本次请求同来源同用途的稳定序号。"
        "expected 仅核验新增节点，来源、用途、序号与 add 对应。"
        "select_output 按本轮查过的 version 与 output 切换可用成品，不会重新生成。change 指定 oldText 时只替换唯一匹配片段，省略则替换全文。move 使用绝对坐标。"
        "tidy 对指定编号中 movable 的本会话节点就近避让，跳过手动调整过的节点。reserveRight、reserveBelow 为希望额外留出的画布距离。只在用户指定位置或要求重排时用 move、align 或 arrange 改动已有排版。"
        "arrange 支持连线分支 branches、按目标顺序单列 column、网格 grid 等排版。文本默认固定大小，长文可滚动。仅明确要求展开全文时设置 fitText=true。"
    ),
}


def declaration(name: ToolName) -> dict[str, Any]:
    schema = TOOL_MODELS[name].model_json_schema()
    schema["properties"].pop("tool")
    schema["required"].remove("tool")
    return {
        "type": "function",
        "function": {"name": name, "description": DESCRIPTIONS[name], "parameters": schema},
    }


class ToolCall(DTO):
    id: str = Field(min_length=1, max_length=160)
    name: ToolName
    arguments: str = Field(max_length=100_000)
    payload: ToolInput | None
    issue: str | None


def parse_call(raw: dict[str, Any]) -> ToolCall:
    fn = raw["function"]
    name = fn["name"]
    params = fn["arguments"]
    dto = TOOL_MODELS[name]
    try:
        body = json.loads(params)
        if not isinstance(body, dict) or "tool" in body:
            raise ValueError
        payload = dto.model_validate({"tool": name, **body}, by_alias=True, by_name=False)
    except ValidationError as error:
        reason = error.errors(include_input=False, include_url=False, include_context=False)[0]
        issue = ".".join(map(str, reason["loc"])) + " " + reason["type"]
        if reason["type"] in {"value_error", "literal_error"}:
            issue += " " + reason["msg"]
    except (ValueError, RecursionError):
        issue = "invalid_json_object"
    else:
        if isinstance(payload, WorkflowBind):
            # 执行参数和 SDK 对话都经浏览器解析，超出安全范围的整数须在传输前转为十进制文本。
            for target in payload.targets:
                for key, value in target.values.items():
                    if type(value) is int and abs(value) > MAX_SAFE_INTEGER:
                        target.values[key] = str(value)
            params = payload.model_dump_json(by_alias=True, exclude={"tool"}, exclude_unset=True)
        return ToolCall(id=raw["id"], name=name, arguments=params, payload=payload, issue=None)
    return ToolCall(id=raw["id"], name=name, arguments=params, payload=None, issue=issue[:240])
