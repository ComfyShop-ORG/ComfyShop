"""保存项目内跨成员复用的工作流参数方案。"""

import sqlalchemy as sa
from alembic import op

revision = "b45a318794dc"
down_revision = "c56d3e61b2fd"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "project_presets",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "project_id",
            sa.String(36),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "workflow_id",
            sa.String(36),
            sa.ForeignKey("workflows.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "version_id",
            sa.String(36),
            sa.ForeignKey("workflow_versions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("parameters", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("project_id", "workflow_id", "name", name="uq_project_preset_name"),
    )
    op.create_index(
        "ix_project_presets_created",
        "project_presets",
        ["project_id", "workflow_id", "created_at", "id"],
    )


def downgrade() -> None:
    op.drop_table("project_presets")
