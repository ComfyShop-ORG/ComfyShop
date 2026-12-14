"""标记需要按 EXIF 方向重新核对尺寸的旧原件。"""

import sqlalchemy as sa
from alembic import op

revision = "c1a5d920e4b3"
down_revision = "31cd90f679e5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "media_objects",
        sa.Column("display_size_checked", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    # 迁移只标记候选。原件可能位于对象存储，不能在迁移事务里逐个下载。
    media = sa.table(
        "media_objects",
        sa.column("content_type"),
        sa.column("width"),
        sa.column("height"),
        sa.column("display_size_checked", sa.Boolean()),
    )
    op.execute(
        media.update()
        .where(
            media.c.content_type.in_(("image/jpeg", "image/png", "image/webp", "image/avif")),
            media.c.width != media.c.height,
        )
        .values(display_size_checked=False)
    )


def downgrade() -> None:
    op.drop_column("media_objects", "display_size_checked")
