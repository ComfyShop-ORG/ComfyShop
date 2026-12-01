"""保存项目批次及各行当前任务，已有任务继续沿用原有队列。"""

import sqlalchemy as sa
from alembic import op

revision = "46a9c1d380bf"
down_revision = "5be82f9ad03c"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "project_batches",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "project_id",
            sa.String(36),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("workflow_name", sa.String(120), nullable=False),
        sa.Column("row_count", sa.Integer(), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
    )
    op.create_index(
        "ix_project_batches_created", "project_batches", ["project_id", "created_at", "id"]
    )
    op.create_table(
        "project_batch_rows",
        sa.Column(
            "batch_id",
            sa.String(36),
            sa.ForeignKey("project_batches.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("position", sa.Integer(), primary_key=True),
        sa.Column("label", sa.String(200), nullable=False),
        sa.Column(
            "task_id", sa.String(36), sa.ForeignKey("tasks.id", ondelete="SET NULL"), unique=True
        ),
    )


def downgrade() -> None:
    op.drop_table("project_batch_rows")
    op.drop_table("project_batches")
