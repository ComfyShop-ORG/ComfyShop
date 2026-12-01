"""给待自动分配的任务保存领取所需的工作机目录条件。"""

import sqlalchemy as sa
from alembic import op

revision = "8ac51f0fbb29"
down_revision = "b45a318794dc"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tasks", sa.Column("dispatch_requirements", sa.JSON(), nullable=True))
    unclaimed = sa.text(
        "dispatch_requirements IS NOT NULL AND machine_id IS NULL "
        "AND status = 'queued' AND deleted_at IS NULL"
    )
    op.create_index(
        "ix_tasks_auto_queue",
        "tasks",
        ["team_id", "queued_at", "id"],
        sqlite_where=unclaimed,
        postgresql_where=unclaimed,
    )


def downgrade() -> None:
    op.drop_index("ix_tasks_auto_queue", table_name="tasks")
    op.drop_column("tasks", "dispatch_requirements")
