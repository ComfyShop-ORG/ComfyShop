"""创建 ComfyShop 当前数据库的表、索引和约束。"""

import sqlalchemy as sa
from alembic import op

revision = "32d7a531d8bf"
down_revision = None
branch_labels = None
depends_on = None

# 预设按显示顺序写入，编号用于生成稳定的标识。
_PRESETS = [
    (
        12,
        "漫剧通用负面提示词",
        "画质",
        "角色五官漂移，发型突变，服饰跳色，瞳孔错位，手指粘连，人物重复，肢体断裂，物体穿插，背景闪烁，线条抖动，动作拖影，低清晰度，色带，画面过曝，边缘白边，意外字幕，角标，水印",
    ),
    (
        13,
        "白模机位与构图参考",
        "参考",
        "将白模当作摄影棚的空间草图。沿用相机高度、俯仰角、视野范围和前后景遮挡，固定门窗、家具与人物落脚点的相对位置。按角色设定重建正常身材和动作，替换灰色表面与低多边形轮廓，补足真实材质和环境光。",
    ),
    (
        3,
        "干净画面",
        "画质",
        "保留主体轮廓和材质的细微变化，让亮部有层次、暗部有细节。减少杂色、压缩色块和过度锐化形成的白边，避免大面积涂抹。",
    ),
    (
        5,
        "参考图配色",
        "风格",
        "只提取{{参考图}}的主色、点缀色、明暗对比和光线冷暖。保持原有主体、构图、空间关系与物体数量，整组画面的色彩倾向统一。",
    ),
    (
        4,
        "真实动作衔接",
        "动作",
        "人物动作有明确的起势、发力和收势，身体重心随动作平稳转移。脚底接触地面时不滑动，发丝和衣摆随惯性自然停下。",
    ),
    (
        14,
        "深度视频参考",
        "参考",
        "沿用深度视频里各主体与镜头的距离变化。按时间对齐人物的进出画位置、转身节点和前后遮挡，保留镜头运动轨迹。人物外观、服饰和环境由新设定决定，画面中不保留深度图的灰阶、色带或轮廓线。",
    ),
    (
        6,
        "角色换装",
        "人物",
        "将图一中人物的服装换成图二的服装，保持面部特征、发型、体态和原有姿势。根据当前光源调整衣料明暗，褶皱符合动作和材质。",
    ),
    (
        2,
        "产品材质还原",
        "商品",
        "以参考图中的产品为准，保留轮廓、比例、颜色、接缝和标识。柔光从左上方照入，细小的高光沿边缘延伸，接触阴影自然，背景干净。",
    ),
    (
        8,
        "多人特征一致",
        "人物",
        "各人物保持独立的脸型、发型、服装颜色与配饰，移动和遮挡前后仍能辨认。保持人物数量和左右关系，避免特征互换或融合。",
    ),
    (
        15,
        "真实皮肤质感",
        "人物",
        "在脸颊、鼻翼和额头保留不同的皮肤纹理，眼角细纹随表情变化。让细小高光顺着面部起伏过渡，保留轻微色差和绒毛。避免统一磨皮、塑料反光和过于对称的五官。",
    ),
    (
        16,
        "空间透视校正",
        "构图",
        "先确定视平线和消失点，再按同一机位校准地面、墙面与家具边缘。用门框和人物身高作为尺度，近景遮挡远景，脚底与物件底面落在正确的接触平面上。避免悬浮、错层和结构断开。",
    ),
    (
        7,
        "缓慢推进",
        "镜头",
        "镜头沿光轴平稳靠近主体，从中景连续过渡到近景。焦点始终跟随主体，前后景的相对移动符合真实透视，收尾自然减速。",
    ),
    (
        17,
        "手部与肢体结构",
        "人物",
        "按人物姿势检查肩、肘、腕和手指的连接。每只手有五指，允许自然遮挡，不为凑数额外露出手指。握持时拇指与其余手指从两侧贴住物体，受力点明确，不穿透表面或与道具融合。",
    ),
    (
        18,
        "画面文字准确呈现",
        "文字",
        "画面中只排印「{{指定文字}}」。逐字保留原文、大小写和标点，保证笔画完整，字距均匀，文字基线与承载平面一致。背景不出现补充文案、随机字符、签名或水印。",
    ),
    (
        19,
        "局部修改与区域保护",
        "编辑",
        "仅在{{修改区域}}内完成以下改动：{{修改要求}}。锁定区域外的镜头位置、人物身份、轮廓和环境细节。沿边缘延续原有纹理、光线和景深，只在必要的接触位置补入阴影或反射。",
    ),
    (
        20,
        "提取角色设定",
        "人物",
        "依据参考素材整理一份可跨镜头复用的角色设定。分段记录面部轮廓与辨识特征、发型与发色、身形比例、服装层次与材质、固定配饰。将临时表情、姿势和环境与稳定特征分开，不推断看不清的细节。最后给出一段简洁的角色描述。",
    ),
    (
        21,
        "统一光影方向",
        "光影",
        "以场景中最明确的光源确定主光角度。统一人物和道具的亮面、暗面与投影方向，让遮挡物截断光线，阴影随距离变软。镜面高光随观察角度改变，暗部只保留来自周围环境的合理反光。",
    ),
    (
        0,
        "自然光人像",
        "摄影",
        "{{人物}}站在临窗的位置。柔和的侧光落在面部，保留真实的皮肤纹理和头发细节。背景轻微虚化，色温自然，眼神清晰。",
    ),
    (
        1,
        "电影感空镜",
        "镜头",
        "清晨的{{场景}}，远处笼着一层薄雾。镜头从前景遮挡物后缓慢横移，露出空间的纵深。光线和阴影随移动自然变化，全程保持同一镜头。",
    ),
    (
        9,
        "手绘旅行海报",
        "风格",
        "以{{地点}}的地貌和建筑为主体，用有限的色块分出前景、中景与远景。保留纸张的细小纹理与手工套色痕迹，画面上方留出标题空间。",
    ),
    (
        10,
        "商业静物布光",
        "摄影",
        "将{{商品}}放置在低反光的台面上。大面积柔光勾勒主体，一束窄光描出背光侧轮廓，台面有轻微倒影。画面留白充足，视觉重心明确。",
    ),
    (
        11,
        "通用负面提示词",
        "画质",
        "低清晰度，重复主体，轮廓重影，透视错乱，结构变形，多余肢体，手指粘连，过曝，死黑，过度磨皮，噪点，压缩伪影，乱码，水印",
    ),
]


def upgrade() -> None:
    op.create_table(
        "auth_attempts",
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("window_start", sa.BigInteger(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("key"),
    )
    op.create_table(
        "media_objects",
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("storage_name", sa.String(length=96), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("content_type", sa.String(length=80), nullable=False),
        sa.Column("width", sa.Integer(), nullable=True),
        sa.Column("height", sa.Integer(), nullable=True),
        sa.Column("duration_ms", sa.BigInteger(), nullable=True),
        sa.Column("has_audio", sa.Boolean()),
        sa.PrimaryKeyConstraint("sha256"),
        sa.UniqueConstraint("storage_name"),
    )
    op.create_table(
        "official_worker_polls",
        sa.Column("adapter", sa.String(length=64), nullable=False),
        sa.Column("last_polled_at", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint("adapter"),
    )
    op.create_table(
        "original_deletions",
        sa.Column("storage_name", sa.String(length=96), nullable=False),
        sa.Column("retry_at", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint("storage_name"),
    )
    op.create_index(
        op.f("ix_original_deletions_retry_at"), "original_deletions", ["retry_at"], unique=False
    )
    op.create_table(
        "users",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("username", sa.String(length=32), nullable=False),
        sa.Column("username_key", sa.String(length=64), nullable=False),
        sa.Column(
            "official_import_granted", sa.Boolean(), server_default=sa.false(), nullable=False
        ),
        sa.Column("nickname", sa.String(length=32), nullable=True),
        sa.Column("avatar_digest", sa.String(length=64), nullable=True),
        sa.Column("avatar_image", sa.LargeBinary(), nullable=True),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=True),
        sa.Column("email_key", sa.String(length=254), nullable=True),
        sa.Column("pending_email", sa.String(length=254), nullable=True),
        sa.Column("pending_email_token", sa.String(length=64), nullable=True),
        sa.Column("pending_email_expires_at", sa.BigInteger(), nullable=True),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("deleted_at", sa.BigInteger(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("username_key"),
    )
    op.create_index(op.f("ix_users_email_key"), "users", ["email_key"], unique=True)
    op.create_index(
        op.f("ix_users_pending_email_token"), "users", ["pending_email_token"], unique=True
    )
    op.create_table(
        "official_workflow_covers",
        sa.Column("official_key", sa.String(length=120), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.ForeignKeyConstraint(
            ["sha256"],
            ["media_objects.sha256"],
        ),
        sa.PrimaryKeyConstraint("official_key"),
    )
    op.create_index(
        op.f("ix_official_workflow_covers_sha256"),
        "official_workflow_covers",
        ["sha256"],
        unique=False,
    )
    op.create_table(
        "password_resets",
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("token_hash"),
    )
    op.create_index(
        op.f("ix_password_resets_user_id"), "password_resets", ["user_id"], unique=False
    )
    op.create_table(
        "sessions",
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("token_hash"),
    )
    op.create_index(op.f("ix_sessions_expires_at"), "sessions", ["expires_at"], unique=False)
    op.create_index(op.f("ix_sessions_user_id"), "sessions", ["user_id"], unique=False)
    op.create_table(
        "teams",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("avatar_digest", sa.String(length=64), nullable=True),
        sa.Column("avatar_image", sa.LargeBinary(), nullable=True),
        sa.Column("created_by_id", sa.String(length=36), nullable=False),
        sa.Column("profile_public", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("archived_at", sa.BigInteger(), nullable=True),
        sa.Column("tv_default_workflows", sa.JSON()),
        sa.ForeignKeyConstraint(
            ["created_by_id"],
            ["users.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "workspace_shares",
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("viewer_id", sa.String(length=36), nullable=False),
        sa.CheckConstraint("owner_id <> viewer_id", name="workspace_share_other_user"),
        sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["viewer_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("owner_id", "viewer_id"),
    )
    op.create_index(
        op.f("ix_workspace_shares_viewer_id"), "workspace_shares", ["viewer_id"], unique=False
    )
    op.create_table(
        "assets",
        sa.Column("team_id", sa.String(length=36), nullable=True),
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("saved_at", sa.BigInteger(), nullable=True),
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("filename", sa.String(length=200), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("content_type", sa.String(length=80), nullable=False),
        sa.Column("save_on_submit", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["sha256"],
            ["media_objects.sha256"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_assets_created", "assets", ["created_at", "id"], unique=False)
    op.create_index(op.f("ix_assets_owner_id"), "assets", ["owner_id"], unique=False)
    op.create_index("ix_assets_owner_saved", "assets", ["owner_id", "saved_at", "id"], unique=False)
    op.create_index(op.f("ix_assets_sha256"), "assets", ["sha256"], unique=False)
    op.create_index("ix_assets_team_saved", "assets", ["team_id", "saved_at", "id"], unique=False)
    op.create_table(
        "machines",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("team_id", sa.String(length=36), nullable=True),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("key_hash", sa.String(length=64), nullable=False),
        sa.Column("key_prefix", sa.String(length=16), nullable=False),
        sa.Column("worker_kind", sa.String(length=40), server_default="comfyui", nullable=False),
        sa.Column("connection_scope", sa.String(length=80), nullable=True),
        sa.Column("credential", sa.Text(), nullable=True),
        sa.Column("connection_revision", sa.String(length=36), nullable=True),
        sa.Column("device", sa.String(length=200), nullable=False),
        sa.Column("capabilities", sa.JSON(), nullable=False),
        sa.Column("runtime_info", sa.JSON(), nullable=True),
        sa.Column("update_info", sa.JSON(), nullable=True),
        sa.Column("catalog", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("catalog_hash", sa.String(length=64), nullable=True),
        sa.Column("catalog_synced_at", sa.BigInteger(), nullable=True),
        sa.Column("comfy_status", sa.String(length=16), nullable=True),
        sa.Column("startup_issue", sa.String(length=24), nullable=True),
        sa.Column("startup_issue_at", sa.BigInteger(), nullable=True),
        sa.Column("last_seen", sa.BigInteger(), nullable=True),
        sa.Column("busy_until", sa.BigInteger(), nullable=False),
        sa.Column("paused", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("revoked_at", sa.BigInteger(), nullable=True),
        sa.Column("deleted_at", sa.BigInteger(), nullable=True),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("key_hash"),
    )
    op.create_index(op.f("ix_machines_owner_id"), "machines", ["owner_id"], unique=False)
    op.create_index(op.f("ix_machines_team_id"), "machines", ["team_id"], unique=False)
    op.create_table(
        "projects",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("team_id", sa.String(length=36), nullable=True),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("description", sa.String(length=480), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("archived_at", sa.BigInteger(), nullable=True),
        sa.Column("deleted_at", sa.BigInteger(), nullable=True),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_projects_owner_created",
        "projects",
        ["owner_id", "team_id", "created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_projects_team_created", "projects", ["team_id", "created_at", "id"], unique=False
    )
    op.create_table(
        "team_events",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("team_id", sa.String(length=36), nullable=False),
        sa.Column("actor_id", sa.String(length=36), nullable=False),
        sa.Column("action", sa.String(length=40), nullable=False),
        sa.Column("record_id", sa.String(length=36), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["actor_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_team_events_team_created", "team_events", ["team_id", "created_at", "id"], unique=False
    )
    op.create_table(
        "team_members",
        sa.Column("team_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column(
            "role",
            sa.Enum(
                "reader",
                "editor",
                "manager",
                "owner",
                name="team_role",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
        ),
        sa.PrimaryKeyConstraint("team_id", "user_id"),
    )
    op.create_index(op.f("ix_team_members_user_id"), "team_members", ["user_id"], unique=False)
    op.create_index(
        "uq_team_owner",
        "team_members",
        ["team_id"],
        unique=True,
        sqlite_where=sa.text("role = 'owner'"),
        postgresql_where=sa.text("role = 'owner'"),
    )
    op.create_table(
        "tv_canvases",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("team_id", sa.String(length=36), nullable=True),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("description", sa.String(length=480), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("archived_at", sa.BigInteger(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("graph", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.BigInteger(), nullable=False),
        sa.Column("deleted_at", sa.BigInteger(), nullable=True),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_tv_canvases_owner_created",
        "tv_canvases",
        ["owner_id", "team_id", "created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_tv_canvases_team_created", "tv_canvases", ["team_id", "created_at", "id"], unique=False
    )
    op.create_table(
        "web_push_subscriptions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("session_hash", sa.String(length=64), nullable=False),
        sa.Column("endpoint_hash", sa.String(length=64), nullable=False),
        sa.Column("endpoint", sa.Text(), nullable=False),
        sa.Column("p256dh", sa.String(length=87), nullable=False),
        sa.Column("auth", sa.String(length=22), nullable=False),
        sa.Column("language", sa.String(length=8), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=True),
        sa.ForeignKeyConstraint(["session_hash"], ["sessions.token_hash"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("endpoint_hash"),
        sa.UniqueConstraint("session_hash"),
    )
    op.create_table(
        "workflows",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("team_id", sa.String(length=36), nullable=True),
        sa.Column("official_key", sa.String(length=120), nullable=True),
        sa.Column("remote_source", sa.String(length=256), nullable=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("category", sa.String(length=32), nullable=False),
        sa.Column("published", sa.Boolean(), nullable=False),
        sa.Column("published_version_id", sa.String(length=36), nullable=True),
        sa.Column("cover_work_id", sa.String(length=36), nullable=True),
        sa.Column("default_cover_sha256", sa.String(length=64), nullable=True),
        sa.Column("default_cover_frame_ms", sa.Integer(), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("updated_at", sa.BigInteger(), nullable=False),
        sa.Column("deleted_at", sa.BigInteger(), nullable=True),
        sa.Column("default_version_id", sa.String(36)),
        sa.CheckConstraint(
            "category IN ('image','image_tool','video','video_tool','audio','3d','vector','llm','node_basics','product_ads','character_fashion','brand_design')",
            name="workflow_category",
        ),
        sa.ForeignKeyConstraint(
            ["default_cover_sha256"],
            ["media_objects.sha256"],
            name="fk_workflows_default_cover_sha256",
        ),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_workflows_default_cover_sha256"),
        "workflows",
        ["default_cover_sha256"],
        unique=False,
    )
    op.create_index(
        "ix_workflows_official_key",
        "workflows",
        ["official_key"],
        unique=True,
        sqlite_where=sa.text("team_id IS NULL"),
        postgresql_where=sa.text("team_id IS NULL"),
    )
    op.create_index(op.f("ix_workflows_owner_id"), "workflows", ["owner_id"], unique=False)
    op.create_index(
        "ix_workflows_public_updated",
        "workflows",
        ["published", "deleted_at", "updated_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_workflows_remote_source", "workflows", ["owner_id", "remote_source"], unique=False
    )
    op.create_index(op.f("ix_workflows_team_id"), "workflows", ["team_id"], unique=False)
    op.create_table(
        "favorites",
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("workflow_id", sa.String(length=36), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["workflow_id"],
            ["workflows.id"],
        ),
        sa.PrimaryKeyConstraint("user_id", "workflow_id"),
    )
    op.create_table(
        "machine_links",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("secret_hash", sa.String(length=64), nullable=False),
        sa.Column("code", sa.String(length=8), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("owner_id", sa.String(length=36), nullable=True),
        sa.Column("team_id", sa.String(length=36), nullable=True),
        sa.Column("source_ip", sa.String(length=64), server_default="", nullable=False),
        sa.Column("machine_id", sa.String(length=36), nullable=True),
        sa.Column("reconnect_machine_id", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["machine_id"],
            ["machines.id"],
        ),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["reconnect_machine_id"],
            ["machines.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code"),
        sa.UniqueConstraint("secret_hash"),
    )
    op.create_table(
        "project_assets",
        sa.Column("project_id", sa.String(length=36), nullable=False),
        sa.Column("asset_id", sa.String(length=36), nullable=False),
        sa.ForeignKeyConstraint(["asset_id"], ["assets.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("project_id", "asset_id"),
    )
    op.create_index(
        op.f("ix_project_assets_asset_id"), "project_assets", ["asset_id"], unique=False
    )
    op.create_table(
        "project_workflows",
        sa.Column("project_id", sa.String(length=36), nullable=False),
        sa.Column("workflow_id", sa.String(length=36), nullable=False),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["workflow_id"], ["workflows.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("project_id", "workflow_id"),
    )
    op.create_index(
        op.f("ix_project_workflows_workflow_id"), "project_workflows", ["workflow_id"], unique=False
    )
    op.create_table(
        "team_favorites",
        sa.Column("team_id", sa.String(length=36), nullable=False),
        sa.Column("workflow_id", sa.String(length=36), nullable=False),
        sa.Column("added_by_id", sa.String(length=36), nullable=False),
        sa.ForeignKeyConstraint(
            ["added_by_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.ForeignKeyConstraint(
            ["workflow_id"],
            ["workflows.id"],
        ),
        sa.PrimaryKeyConstraint("team_id", "workflow_id"),
    )
    op.create_table(
        "team_machine_preferences",
        sa.Column("team_id", sa.String(length=36), nullable=False),
        sa.Column("default_machine_id", sa.String(length=36), nullable=True),
        sa.ForeignKeyConstraint(
            ["default_machine_id"],
            ["machines.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.PrimaryKeyConstraint("team_id"),
    )
    op.create_table(
        "tv_canvas_assets",
        sa.Column("tv_id", sa.String(length=36), nullable=False),
        sa.Column("asset_id", sa.String(length=36), nullable=False),
        sa.ForeignKeyConstraint(
            ["asset_id"],
            ["assets.id"],
        ),
        sa.ForeignKeyConstraint(["tv_id"], ["tv_canvases.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("tv_id", "asset_id"),
    )
    op.create_index(
        op.f("ix_tv_canvas_assets_asset_id"), "tv_canvas_assets", ["asset_id"], unique=False
    )
    op.create_table(
        "user_preferences",
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("default_machine_id", sa.String(length=36), nullable=True),
        sa.Column("tv_default_workflows", sa.JSON()),
        sa.ForeignKeyConstraint(
            ["default_machine_id"],
            ["machines.id"],
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
        ),
        sa.PrimaryKeyConstraint("user_id"),
    )
    op.create_table(
        "workflow_versions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("workflow_id", sa.String(length=36), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("graph", sa.JSON(), nullable=False),
        sa.Column("graph_hash", sa.String(length=64), nullable=False),
        sa.Column("translations", sa.JSON(none_as_null=True), nullable=True),
        sa.Column("parameter_layout", sa.JSON(none_as_null=True), nullable=True),
        sa.Column("published", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("worker_kind", sa.String(length=40), server_default="comfyui", nullable=False),
        sa.Column("connection_scope", sa.String(length=80), nullable=True),
        sa.Column("worker_data", sa.JSON(none_as_null=True), nullable=True),
        sa.Column("format", sa.String(length=8), nullable=False),
        sa.Column("requirements", sa.JSON(), nullable=False),
        sa.Column("outputs", sa.JSON(none_as_null=True), nullable=True),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("tv_result_layout", sa.JSON()),
        sa.ForeignKeyConstraint(
            ["workflow_id"],
            ["workflows.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("workflow_id", "number", name="uq_workflow_version_number"),
    )
    op.create_index(
        op.f("ix_workflow_versions_workflow_id"), "workflow_versions", ["workflow_id"], unique=False
    )
    op.create_table(
        "tasks",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("team_id", sa.String(length=36), nullable=True),
        sa.Column("project_id", sa.String(length=36), nullable=True),
        sa.Column("workflow_id", sa.String(length=36), nullable=False),
        sa.Column("version_id", sa.String(length=36), nullable=False),
        sa.Column("workflow_name", sa.String(length=120), nullable=False),
        sa.Column("execution_count", sa.Integer(), nullable=False),
        sa.Column("input_values", sa.JSON(), nullable=False),
        sa.Column("input_schema", sa.JSON(), nullable=False),
        sa.Column("input_graph", sa.JSON(), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "queued",
                "running",
                "succeeded",
                "failed",
                "cancelled",
                name="status",
                native_enum=False,
                length=16,
            ),
            nullable=False,
        ),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("machine_id", sa.String(length=36), nullable=True),
        sa.Column("worker_kind", sa.String(length=40), server_default="comfyui", nullable=False),
        sa.Column("connection_revision", sa.String(length=36), nullable=True),
        sa.Column("worker_data", sa.JSON(none_as_null=True), nullable=True),
        sa.Column("cloud_cancel", sa.String(length=16), nullable=True),
        sa.Column("official_taken_over", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("claim_id", sa.String(length=36), nullable=True),
        sa.Column("lease_hash", sa.String(length=64), nullable=True),
        sa.Column("lease_expires_at", sa.BigInteger(), nullable=True),
        sa.Column("event_seq", sa.Integer(), server_default="0", nullable=False),
        sa.Column("stage", sa.String(length=24), server_default="queued", nullable=False),
        sa.Column("prompt_id", sa.String(length=64), nullable=True),
        sa.Column("idempotency_key", sa.String(length=64), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("source_execution_id", sa.String(length=36), nullable=True),
        sa.Column("source_work_id", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("queued_at", sa.BigInteger(), nullable=False),
        sa.Column("updated_at", sa.BigInteger(), nullable=False),
        sa.Column("deleted_at", sa.BigInteger(), nullable=True),
        sa.Column("error", sa.JSON()),
        sa.Column("version_was_published", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.CheckConstraint(
            "status IN ('queued','running','succeeded','failed','cancelled')", name="task_status"
        ),
        sa.CheckConstraint("execution_count BETWEEN 1 AND 32", name="task_execution_count"),
        sa.CheckConstraint("progress BETWEEN 0 AND 100", name="task_progress"),
        sa.ForeignKeyConstraint(
            ["machine_id"],
            ["machines.id"],
        ),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
        ),
        sa.ForeignKeyConstraint(
            ["source_execution_id"],
            ["executions.id"],
            name="fk_tasks_source_execution",
            use_alter=True,
        ),
        sa.ForeignKeyConstraint(
            ["source_work_id"], ["works.id"], name="fk_tasks_source_work", use_alter=True
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.ForeignKeyConstraint(
            ["version_id"],
            ["workflow_versions.id"],
        ),
        sa.ForeignKeyConstraint(
            ["workflow_id"],
            ["workflows.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("claim_id", name="uq_task_claim"),
        sa.UniqueConstraint("owner_id", "idempotency_key", name="uq_task_idempotency"),
    )
    op.create_index(op.f("ix_tasks_machine_id"), "tasks", ["machine_id"], unique=False)
    op.create_index(
        "ix_tasks_machine_queue", "tasks", ["machine_id", "status", "queued_at", "id"], unique=False
    )
    op.create_index(
        "ix_tasks_owner_created", "tasks", ["owner_id", "created_at", "id"], unique=False
    )
    op.create_index(op.f("ix_tasks_owner_id"), "tasks", ["owner_id"], unique=False)
    op.create_index(
        "ix_tasks_project_created", "tasks", ["project_id", "created_at", "id"], unique=False
    )
    op.create_index("ix_tasks_published_created", "tasks", ["version_was_published", "created_at"])
    op.create_index("ix_tasks_status_lease", "tasks", ["status", "lease_expires_at"], unique=False)
    op.create_index("ix_tasks_team_created", "tasks", ["team_id", "created_at", "id"], unique=False)
    op.create_index(
        "ix_tasks_worker_dispatch",
        "tasks",
        ["worker_kind", "status", "queued_at", "id"],
        unique=False,
    )
    op.create_index(op.f("ix_tasks_workflow_id"), "tasks", ["workflow_id"], unique=False)
    op.create_index("ix_tasks_workflow_owner", "tasks", ["workflow_id", "owner_id"], unique=False)
    op.create_table(
        "executions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("task_id", sa.String(length=36), nullable=False),
        sa.Column("index", sa.Integer(), nullable=False),
        sa.Column("input_values", sa.JSON(), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "queued",
                "running",
                "succeeded",
                "failed",
                "cancelled",
                name="status",
                native_enum=False,
                length=16,
            ),
            nullable=False,
        ),
        sa.Column("prompt_id", sa.String(length=64), nullable=True),
        sa.Column("submission_pending", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("recovery_status", sa.String(length=16), nullable=True),
        sa.Column("retry_task_id", sa.String(length=36), nullable=True),
        sa.Column("manifest", sa.JSON(), nullable=True),
        sa.Column("cover_artifact_id", sa.String(length=36), nullable=True),
        sa.Column("cover_frame_ms", sa.BigInteger(), nullable=True),
        sa.Column("cover_image_sha256", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("updated_at", sa.BigInteger(), nullable=False),
        sa.CheckConstraint(
            "status IN ('queued','running','succeeded','failed','cancelled')",
            name="execution_status",
        ),
        sa.CheckConstraint('"index" BETWEEN 0 AND 31', name="execution_index"),
        sa.ForeignKeyConstraint(
            ["cover_image_sha256"],
            ["media_objects.sha256"],
        ),
        sa.ForeignKeyConstraint(["retry_task_id"], ["tasks.id"], name="fk_execution_retry_task"),
        sa.ForeignKeyConstraint(
            ["task_id"],
            ["tasks.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("task_id", "index", name="uq_execution_index"),
    )
    op.create_index(
        op.f("ix_executions_cover_image_sha256"), "executions", ["cover_image_sha256"], unique=False
    )
    op.create_index(
        "ix_executions_status_updated", "executions", ["status", "updated_at", "id"], unique=False
    )
    op.create_index(op.f("ix_executions_task_id"), "executions", ["task_id"], unique=False)
    op.create_table(
        "official_takeover_waits",
        sa.Column("task_id", sa.String(length=36), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.BigInteger(), nullable=False),
        sa.Column("ended_at", sa.BigInteger(), nullable=False),
        sa.Column("outcome", sa.String(length=8), nullable=False),
        sa.CheckConstraint("outcome IN ('resumed', 'ended')", name="official_wait_outcome"),
        sa.CheckConstraint("number > 0 AND ended_at >= started_at", name="official_wait_interval"),
        sa.ForeignKeyConstraint(["task_id"], ["tasks.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("task_id", "number"),
    )
    op.create_table(
        "task_assets",
        sa.Column("task_id", sa.String(length=36), nullable=False),
        sa.Column("node_id", sa.String(length=120), nullable=False),
        sa.Column("input_name", sa.String(length=256), nullable=False),
        sa.Column("asset_id", sa.String(length=36), nullable=False),
        sa.ForeignKeyConstraint(
            ["asset_id"],
            ["assets.id"],
        ),
        sa.ForeignKeyConstraint(
            ["task_id"],
            ["tasks.id"],
        ),
        sa.PrimaryKeyConstraint("task_id", "node_id", "input_name"),
    )
    op.create_index(op.f("ix_task_assets_asset_id"), "task_assets", ["asset_id"], unique=False)
    op.create_table(
        "tv_canvas_runs",
        sa.Column("task_id", sa.String(length=36), nullable=False),
        sa.Column("tv_id", sa.String(length=36), nullable=False),
        sa.Column("node_id", sa.String(length=36), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("request_key", sa.String(length=64), nullable=False),
        sa.Column("result_display", sa.JSON()),
        sa.ForeignKeyConstraint(["task_id"], ["tasks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["tv_id"], ["tv_canvases.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("task_id"),
        sa.UniqueConstraint("tv_id", "request_key", name="uq_tv_canvas_request"),
    )
    op.create_index("ix_tv_canvas_runs_node", "tv_canvas_runs", ["tv_id", "node_id"], unique=False)
    op.create_table(
        "web_push_deliveries",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("subscription_id", sa.String(length=36), nullable=False),
        sa.Column("task_id", sa.String(length=36), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("retry_at", sa.BigInteger(), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["subscription_id"], ["web_push_subscriptions.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["task_id"], ["tasks.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("subscription_id", "task_id", name="uq_web_push_task"),
    )
    op.create_index(
        op.f("ix_web_push_deliveries_retry_at"), "web_push_deliveries", ["retry_at"], unique=False
    )
    op.create_index(
        op.f("ix_web_push_deliveries_task_id"), "web_push_deliveries", ["task_id"], unique=False
    )
    op.create_table(
        "artifacts",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("task_id", sa.String(length=36), nullable=False),
        sa.Column("client_id", sa.String(length=64), nullable=False),
        sa.Column("execution_id", sa.String(length=36), nullable=False),
        sa.Column("output_node_id", sa.String(length=120), nullable=False),
        sa.Column("output_node_title", sa.String(length=160), nullable=False),
        sa.Column("output_slot", sa.String(length=256), nullable=False),
        sa.Column("output_index", sa.Integer(), nullable=False),
        sa.Column("deleted_at", sa.BigInteger(), nullable=True),
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("filename", sa.String(length=200), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("content_type", sa.String(length=80), nullable=False),
        sa.ForeignKeyConstraint(
            ["execution_id"],
            ["executions.id"],
        ),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["sha256"],
            ["media_objects.sha256"],
        ),
        sa.ForeignKeyConstraint(
            ["task_id"],
            ["tasks.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("task_id", "client_id", name="uq_artifact_upload"),
    )
    op.create_index(op.f("ix_artifacts_execution_id"), "artifacts", ["execution_id"], unique=False)
    op.create_index(op.f("ix_artifacts_owner_id"), "artifacts", ["owner_id"], unique=False)
    op.create_index(op.f("ix_artifacts_sha256"), "artifacts", ["sha256"], unique=False)
    op.create_index(op.f("ix_artifacts_task_id"), "artifacts", ["task_id"], unique=False)
    op.create_table(
        "works",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("owner_id", sa.String(length=36), nullable=False),
        sa.Column("team_id", sa.String(length=36), nullable=True),
        sa.Column("workflow_id", sa.String(length=36), nullable=False),
        sa.Column("version_id", sa.String(length=36), nullable=False),
        sa.Column("execution_id", sa.String(length=36), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("cover_artifact_id", sa.String(length=36), nullable=False),
        sa.Column("cover_frame_ms", sa.BigInteger(), nullable=True),
        sa.Column("cover_image_sha256", sa.String(length=64), nullable=True),
        sa.Column("input_values", sa.JSON(), nullable=False),
        sa.Column("published", sa.Boolean(), nullable=False),
        sa.Column("outputs_only", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("deleted_at", sa.BigInteger(), nullable=True),
        sa.ForeignKeyConstraint(
            ["cover_artifact_id"],
            ["artifacts.id"],
        ),
        sa.ForeignKeyConstraint(
            ["cover_image_sha256"],
            ["media_objects.sha256"],
        ),
        sa.ForeignKeyConstraint(
            ["execution_id"],
            ["executions.id"],
        ),
        sa.ForeignKeyConstraint(
            ["owner_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["team_id"],
            ["teams.id"],
        ),
        sa.ForeignKeyConstraint(
            ["version_id"],
            ["workflow_versions.id"],
        ),
        sa.ForeignKeyConstraint(
            ["workflow_id"],
            ["workflows.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_works_cover_image_sha256"), "works", ["cover_image_sha256"], unique=False
    )
    op.create_index(op.f("ix_works_execution_id"), "works", ["execution_id"], unique=False)
    op.create_index(op.f("ix_works_owner_id"), "works", ["owner_id"], unique=False)
    op.create_index("ix_works_team_created", "works", ["team_id", "created_at", "id"], unique=False)
    op.create_index(op.f("ix_works_workflow_id"), "works", ["workflow_id"], unique=False)
    op.create_index(
        "ix_works_workflow_owner_public_created",
        "works",
        ["workflow_id", "owner_id", "published", "deleted_at", "created_at", "id"],
        unique=False,
    )
    op.create_table(
        "work_artifacts",
        sa.Column("work_id", sa.String(length=36), nullable=False),
        sa.Column("artifact_id", sa.String(length=36), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["artifact_id"],
            ["artifacts.id"],
        ),
        sa.ForeignKeyConstraint(
            ["work_id"],
            ["works.id"],
        ),
        sa.PrimaryKeyConstraint("work_id", "artifact_id"),
        sa.UniqueConstraint("work_id", "position", name="uq_work_artifact_position"),
    )
    op.create_table(
        "work_assets",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("work_id", sa.String(length=36), nullable=False),
        sa.Column("filename", sa.String(length=200), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("content_type", sa.String(length=80), nullable=False),
        sa.ForeignKeyConstraint(
            ["sha256"],
            ["media_objects.sha256"],
        ),
        sa.ForeignKeyConstraint(
            ["work_id"],
            ["works.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_work_assets_sha256"), "work_assets", ["sha256"], unique=False)
    op.create_index(op.f("ix_work_assets_work_id"), "work_assets", ["work_id"], unique=False)

    presets = op.create_table(
        "prompt_presets",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id")),
        sa.Column("team_id", sa.String(36), sa.ForeignKey("teams.id")),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("category", sa.String(40), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("updated_at", sa.BigInteger(), nullable=False),
        sa.Column("deleted_at", sa.BigInteger()),
        sa.CheckConstraint("owner_id IS NOT NULL OR team_id IS NULL", name="ck_prompt_owner"),
    )
    op.create_index(
        "ix_prompt_presets_owner_updated",
        "prompt_presets",
        ["owner_id", "team_id", "updated_at", "id"],
    )
    op.create_index(
        "ix_prompt_presets_team_updated", "prompt_presets", ["team_id", "updated_at", "id"]
    )
    op.create_table(
        "prompt_preferences",
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("space_id", sa.String(36), primary_key=True),
        sa.Column("preset_id", sa.String(36), sa.ForeignKey("prompt_presets.id"), primary_key=True),
        sa.Column("favorite", sa.Boolean(), nullable=False),
        sa.Column("used_at", sa.BigInteger()),
    )
    op.bulk_insert(
        presets,
        [
            {
                "id": f"73eed890-8244-4d85-933a-{key:012d}",
                "name": name,
                "category": category,
                "content": content,
                "updated_at": len(_PRESETS) - i,
            }
            for i, (key, name, category, content) in enumerate(_PRESETS)
        ],
    )

    # PostgreSQL 需在执行和作品表建立后添加任务的循环引用。
    if op.get_context().dialect.name == "postgresql":
        op.create_foreign_key(
            "fk_tasks_source_execution", "tasks", "executions", ["source_execution_id"], ["id"]
        )
        op.create_foreign_key("fk_tasks_source_work", "tasks", "works", ["source_work_id"], ["id"])


def downgrade() -> None:
    if op.get_context().dialect.name == "postgresql":
        op.drop_constraint("fk_tasks_source_work", "tasks", type_="foreignkey")
        op.drop_constraint("fk_tasks_source_execution", "tasks", type_="foreignkey")
    op.drop_table("prompt_preferences")
    op.drop_table("prompt_presets")
    op.drop_table("work_assets")
    op.drop_table("work_artifacts")
    op.drop_table("works")
    op.drop_table("artifacts")
    op.drop_table("web_push_deliveries")
    op.drop_table("tv_canvas_runs")
    op.drop_table("task_assets")
    op.drop_table("official_takeover_waits")
    op.drop_table("executions")
    op.drop_table("tasks")
    op.drop_table("workflow_versions")
    op.drop_table("user_preferences")
    op.drop_table("tv_canvas_assets")
    op.drop_table("team_machine_preferences")
    op.drop_table("team_favorites")
    op.drop_table("project_workflows")
    op.drop_table("project_assets")
    op.drop_table("machine_links")
    op.drop_table("favorites")
    op.drop_table("workflows")
    op.drop_table("web_push_subscriptions")
    op.drop_table("tv_canvases")
    op.drop_table("team_members")
    op.drop_table("team_events")
    op.drop_table("projects")
    op.drop_table("machines")
    op.drop_table("assets")
    op.drop_table("workspace_shares")
    op.drop_table("teams")
    op.drop_table("sessions")
    op.drop_table("password_resets")
    op.drop_table("official_workflow_covers")
    op.drop_table("users")
    op.drop_table("original_deletions")
    op.drop_table("official_worker_polls")
    op.drop_table("media_objects")
    op.drop_table("auth_attempts")
