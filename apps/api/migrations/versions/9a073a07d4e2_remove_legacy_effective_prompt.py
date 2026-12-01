"""清理旧基线遗留的空提示词列。"""

import sqlalchemy as sa
from alembic import op
from alembic.util import CommandError

revision = "9a073a07d4e2"
down_revision = "46a9c1d380bf"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_context().as_sql:
        raise CommandError("此迁移需要连接数据库以检查遗留提示词列和数据。")
    connection = op.get_bind()
    # PostgreSQL 串行化检查和删除。SQLite 已由迁移环境取得写锁。
    if connection.dialect.name == "postgresql":
        connection.exec_driver_sql("LOCK TABLE executions IN ACCESS EXCLUSIVE MODE")
    columns = sa.inspect(connection).get_columns("executions")
    if not any(column["name"] == "effective_prompt" for column in columns):
        return
    nonempty = connection.exec_driver_sql(
        "SELECT 1 FROM executions WHERE effective_prompt IS NOT NULL LIMIT 1"
    ).first()
    if nonempty is not None:
        raise CommandError(
            "executions.effective_prompt 存在非空值，请保留并处理历史提示词后再升级。"
        )
    op.drop_column("executions", "effective_prompt")


def downgrade() -> None:
    """沿用上一修订定义的表结构。"""
