"""保存项目成品的入选标记。"""

import sqlalchemy as sa
from alembic import op

revision = "13c801fa3d52"
down_revision = "9a073a07d4e2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "project_picks",
        sa.Column(
            "project_id",
            sa.String(36),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "artifact_id",
            sa.String(36),
            sa.ForeignKey("artifacts.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    op.create_index("ix_project_picks_artifact_id", "project_picks", ["artifact_id"])


def downgrade() -> None:
    op.drop_table("project_picks")
