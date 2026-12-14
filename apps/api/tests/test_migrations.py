from hashlib import sha256
from io import BytesIO
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from PIL import Image
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session
from test_tv import TVS, node, save_canvas, start
from test_tv_results import native_machine, starts_grid

from comfyshop_api.db import Base, make_engine
from comfyshop_api.models import MediaObject, TvCanvas, TvRun
from comfyshop_api.services.originals import check_original_sizes


@pytest.mark.parametrize("dialect", ["sqlite", "postgresql"])
def test_empty_database_migration_round_trip(dialect, tmp_path, request):
    url = (
        f"sqlite:///{tmp_path / 'schema.db'}"
        if dialect == "sqlite"
        else request.getfixturevalue("pg_url")
    )
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.attributes["database_url"] = url
    engine = make_engine(url)
    try:
        command.upgrade(config, "head")
        command.check(config)
        schema = inspect(engine)
        assert "effective_prompt" not in {col["name"] for col in schema.get_columns("executions")}
        artifacts = {col["name"]: col for col in schema.get_columns("artifacts")}
        for key in ("output_node_id", "output_node_title", "output_slot", "output_index"):
            assert artifacts[key]["default"] is None and not artifacts[key]["nullable"]
        # 任务引用执行和作品，两个表又引用任务。核对两类数据库实际建立的外键。
        sources = {
            (tuple(fk["constrained_columns"]), fk["referred_table"])
            for fk in schema.get_foreign_keys("tasks")
        }
        assert (("source_execution_id",), "executions") in sources
        assert (("source_work_id",), "works") in sources

        command.downgrade(config, "base")
        assert inspect(engine).get_table_names() == ["alembic_version"]
        command.upgrade(config, "head")
        assert set(inspect(engine).get_table_names()) == set(Base.metadata.tables) | {
            "alembic_version"
        }
    finally:
        engine.dispose()


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_upgrade_checks_rotated_originals_once_and_retries_missing_files(settings):
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.attributes["database_url"] = settings.database_dsn
    engine = make_engine(settings.database_dsn)
    directory = settings.original_dir
    directory.mkdir(parents=True, exist_ok=True)
    photos = {}
    try:
        with Session(engine) as db, db.begin():
            # 升级时可能同时存在按编码方向和按显示方向登记的记录。
            for orientation, size in [(6, (39, 65)), (8, (65, 39))]:
                exif = Image.Exif()
                exif[274] = orientation
                stream = BytesIO()
                Image.new("RGB", (39, 65), "blue").save(stream, "JPEG", exif=exif)
                content = stream.getvalue()
                digest = sha256(content).hexdigest()
                photos[digest] = content
                db.add(
                    MediaObject(
                        sha256=digest,
                        storage_name=digest,
                        size=len(content),
                        content_type="image/jpeg",
                        width=size[0],
                        height=size[1],
                    )
                )
        command.downgrade(config, "31cd90f679e5")
        command.upgrade(config, "head")
        missing, available = sorted(photos)
        (directory / available).write_bytes(photos[available])
        with Session(engine) as db:
            storage = settings.media_storage
            assert check_original_sizes(db, storage, "") == available
            assert not db.get_one(MediaObject, missing).display_size_checked
            assert db.get_one(MediaObject, available).display_size_checked
            (directory / missing).write_bytes(photos[missing])
            assert check_original_sizes(db, storage, available) == ""
            assert check_original_sizes(db, storage, "") == missing
            assert check_original_sizes(db, storage, "") is None
            for digest, content in photos.items():
                media = db.get_one(MediaObject, digest)
                assert (media.width, media.height) == (65, 39)
                assert (directory / digest).read_bytes() == content
    finally:
        engine.dispose()


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_tv_upgrade_keeps_graph_and_freezes_sources(authenticated, settings):
    client = authenticated
    mid, _ = native_machine(client, {})
    canvas, source, target, flow, schema = starts_grid(client, mid, {})
    caption = node("text", text="镜头说明", width=240, height=160)
    graph = canvas["graph"]
    canvas = (
        save_canvas(client, canvas, [*graph["nodes"], caption], graph["edges"])
        .raise_for_status()
        .json()
    )
    task = start(client, canvas, target, flow, schema_hash=schema).raise_for_status().json()
    url = f"{TVS}/{canvas['id']}"
    before = client.get(url).raise_for_status().json()

    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.attributes["database_url"] = settings.database_dsn
    command.downgrade(config, "32d7a531d8bf")
    engine = client.app.state.engine
    with Session(engine) as db, db.begin():
        row = db.get_one(TvCanvas, canvas["id"])
        original = dict(row.graph)
        del original["saved_views"]
        original["nodes"][-1]["fit_text"] = True
        row.graph = original
        db.execute(
            text("UPDATE tv_canvas_runs SET result_display = NULL WHERE task_id = :id"),
            {"id": task["id"]},
        )

    command.upgrade(config, "head")
    after = client.get(url).raise_for_status().json()
    assert (after["revision"], after["graph"]) == (before["revision"], before["graph"])
    with Session(engine) as db:
        assert db.get_one(TvRun, task["id"]).result_display == {
            "sources": [source["id"]],
            "layout": None,
            "shape": None,
        }
