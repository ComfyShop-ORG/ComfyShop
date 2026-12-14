"""供静态检查识别由框架读取的成员，独立于应用的导入链。"""

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from urllib.request import HTTPRedirectHandler
    from xml.parsers.expat import XMLParserType
    from zipfile import ZipInfo

    from uvicorn import Server

    from comfyshop_api import schemas
    from comfyshop_api.api.health import HealthResponse
    from comfyshop_api.core.categories import WorkflowCategory
    from comfyshop_api.core.config import Settings
    from comfyshop_api.services import tv_tools
    from comfyshop_api.services.tv_assistant import AssistantReply
    from comfyshop_official_worker.atlas_cloud import CompositionChunk
    from comfyshop_official_worker.quotes import UnitQuote
    from comfyshop_worker.config import RecoveryRecord, RunRecord, WorkerState

    # Pydantic 动态读取模型配置并序列化这些字段。
    WorkflowCategory.IMAGE_TOOL
    WorkflowCategory.VIDEO
    WorkflowCategory.VIDEO_TOOL
    WorkflowCategory.AUDIO
    WorkflowCategory.MODEL_3D
    WorkflowCategory.VECTOR
    WorkflowCategory.LLM
    WorkflowCategory.NODE_BASICS
    WorkflowCategory.PRODUCT_ADS
    WorkflowCategory.CHARACTER_FASHION
    WorkflowCategory.BRAND_DESIGN
    Settings.model_config
    HealthResponse.service
    tv_tools.AddNode.op
    tv_tools.CanvasRead.room
    tv_tools.TidyNodes.reserve_right
    tv_tools.TidyNodes.reserve_below
    tv_tools.CanvasEdit.relation
    tv_tools.InspectSources.transcribe
    tv_tools.InspectSources.lip_motion
    tv_tools.InspectSources.depth
    tv_tools.InspectSources.request_access
    tv_tools.InspectSources.replace_visuals
    tv_tools.WorkflowTarget.append_prompt
    tv_tools.Generate.allow_unlisted
    tv_tools.Generate.wait_for_outputs
    tv_tools.CheckTasks.wait_for_outputs
    tv_tools.MixTrack.gain
    tv_tools.ExportSequence.gain
    tv_tools.ExportSequence.fade_ms
    tv_tools.ExportSequence.with_audio
    tv_tools.AlignNodes.alignment
    tv_tools.ArrangeNodes.fit_text
    AssistantReply.input_tokens
    AssistantReply.output_tokens
    AssistantReply.reasoning_tokens
    AssistantReply.cached_tokens
    schemas.TvResultSettings.output_nodes
    schemas.TvResultSettings.dimension_fields
    schemas.WorkRead.workflow_published
    schemas.AuthorRead.avatar_url
    schemas.MediaRead.src
    schemas.MediaRead.video_preview
    schemas.MediaRead.waveform
    schemas.WorkflowRead.author
    schemas.WorkflowRead.author_profile
    schemas.WorkflowVersions.current_version_id
    schemas.WorkspaceRead.favorite_ids
    schemas.WorkspaceRead.can_manage_official_import_grants
    schemas.WorkspaceRead.can_use_tv_assistant
    schemas.TeamEventRead.actor_name
    schemas.TeamEventRead.actor_username
    schemas.AssetUsage.used_bytes
    schemas.AssetUsage.remaining_bytes
    schemas.AssetUsage.limit_bytes
    schemas.CostEstimate.unit_price
    schemas.CostEstimate.currency
    schemas.CostEstimate.serialize_price
    schemas.TaskActivity.active_tasks
    schemas.TaskActivity.completed_executions
    schemas.TaskProgressRead.takeover_history
    schemas.WorkerRoute.imports_reference
    schemas.JobRead.worker_context
    schemas.MachineRead.online
    schemas.MachineRead.busy
    schemas.MachineRead.revoked
    schemas.MachineRead.node_count
    schemas.MachineRead.update_available
    schemas.MachinePage.worker_release
    schemas.MachineHeartbeat.protocol_version
    schemas.ExecutionRead.task_owner_id
    schemas.ExecutionRead.image_count
    schemas.ExecutionRead.video_count
    schemas.ExecutionRead.audio_count
    schemas.ExecutionRead.model_count
    schemas.ExecutionRead.text_count
    schemas.ExecutionRead.artifact_count
    schemas.WorkRead.asset_count
    schemas.WorkRead.author_profile
    schemas.NodeInput.multiline
    schemas.WorkflowInput.primary
    schemas.WorkflowInput.named
    schemas.MachineLinkStart.expires_in
    schemas.MachineLinkStart.interval
    schemas.MachineLinkStart.verification_path
    schemas.MachineLinkRead.requested_at
    schemas.MachineLinkRead.same_network
    schemas.WorkflowParameterDisplay.display_name
    schemas.WorkflowParameterDisplay.help
    schemas.TaskInputsRead.comparisons
    schemas.OutputComparison.uniform_upscale
    schemas.WorkflowMask.channel_field_id
    schemas.WorkflowForm.parameter_controls
    schemas.WorkflowForm.parameter_presentation
    schemas.WorkflowForm.shared_assets
    schemas.WorkflowFormData.cost_estimate
    schemas.WorkflowFormData.asset_maximums
    schemas.ServiceJobRead.event_sequence
    schemas.OfficialExecution.adapter
    schemas.OfficialExecution.output_kind
    CompositionChunk.positive_styles
    CompositionChunk.negative_styles
    CompositionChunk.context_adherence
    UnitQuote.unitPrice
    UnitQuote.currency

    # 工作机恢复记录通过字典字面量和下标读写这些键。
    RunRecord.clientId
    RunRecord.phase
    RunRecord.startedAt
    RunRecord.executionStarted
    RunRecord.promptId
    RunRecord.uploadedClientIds
    RecoveryRecord.taskId
    RecoveryRecord.expiresAt
    WorkerState.claimId
    WorkerState.leaseSecret
    WorkerState.job
    WorkerState.runs
    WorkerState.uploadedAssets
    WorkerState.index
    WorkerState.progress
    WorkerState.stage
    WorkerState.promptId
    WorkerState.sequence
    WorkerState.failure

    # urllib 调用重定向钩子。Skill 覆盖该钩子，以限定 API 来源。
    HTTPRedirectHandler.redirect_request
    # uvicorn 读取本地 HTTP 服务测试设置的关闭标记。
    Server.should_exit
    # zipfile 写入归档条目时读取权限位。
    ZipInfo.external_attr
    # Expat 解析导出的 SVG 时调用这些处理函数。
    XMLParserType.StartElementHandler
    XMLParserType.StartDoctypeDeclHandler
