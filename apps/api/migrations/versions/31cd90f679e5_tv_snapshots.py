"""补齐画布命名视角，固定已保存的结果来源，保持未展开的成品原样。"""

import sqlalchemy as sa
from alembic import op

revision = "31cd90f679e5"
down_revision = "32d7a531d8bf"
branch_labels = None
depends_on = None


def upgrade() -> None:
    db = op.get_bind()
    canvases = sa.table("tv_canvases", sa.column("id"), sa.column("graph", sa.JSON))
    runs = sa.table(
        "tv_canvas_runs",
        sa.column("tv_id"),
        sa.column("node_id"),
        sa.column("result_display", sa.JSON),
    )
    for tv_id, graph in db.execute(sa.select(canvases)):
        changed = "saved_views" not in graph
        for node in graph["nodes"]:
            if "fit_text" in node:
                # 保留已测量的文本尺寸，移除不属于节点的排版命令参数。
                del node["fit_text"]
                changed = True
        if changed:
            graph.setdefault("saved_views", [])
            db.execute(canvases.update().where(canvases.c.id == tv_id).values(graph=graph))
        missing = (runs.c.tv_id == tv_id) & runs.c.result_display.is_(None)
        for node_id in db.scalars(sa.select(runs.c.node_id).where(missing).distinct()):
            # 只冻结原先展开时使用的连线。不能用今天的工作流布局重排历史结果。
            sources = [edge["source"] for edge in graph["edges"] if edge["target"] == node_id]
            db.execute(
                runs.update()
                .where(missing, runs.c.node_id == node_id)
                .values(result_display={"sources": sources, "layout": None, "shape": None})
            )
    with op.batch_alter_table("tv_canvas_runs") as batch:
        batch.alter_column("result_display", existing_type=sa.JSON(), nullable=False)


def downgrade() -> None:
    with op.batch_alter_table("tv_canvas_runs") as batch:
        batch.alter_column("result_display", existing_type=sa.JSON(), nullable=True)
