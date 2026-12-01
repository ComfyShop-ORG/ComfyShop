"""保留批次每一行关联的原任务、改参任务及补跑。"""

import sqlalchemy as sa
from alembic import op

revision = "c56d3e61b2fd"
down_revision = "13c801fa3d52"
branch_labels = None
depends_on = None


def upgrade() -> None:
    attempts = op.create_table(
        "project_batch_attempts",
        sa.Column(
            "task_id",
            sa.String(36),
            sa.ForeignKey("tasks.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("batch_id", sa.String(36), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("reworked", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["batch_id", "position"],
            ["project_batch_rows.batch_id", "project_batch_rows.position"],
            ondelete="CASCADE",
        ),
    )
    op.create_index("ix_project_batch_attempts_row", attempts.name, ["batch_id", "position"])
    rows = sa.table(
        "project_batch_rows", sa.column("task_id"), sa.column("batch_id"), sa.column("position")
    )
    op.execute(
        attempts.insert().from_select(
            ("task_id", "batch_id", "position", "reworked"),
            sa.select(rows.c.task_id, rows.c.batch_id, rows.c.position, sa.false()).where(
                rows.c.task_id.is_not(None)
            ),
        )
    )


def downgrade() -> None:
    op.drop_table("project_batch_attempts")
