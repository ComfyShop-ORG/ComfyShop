from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.util import CommandError
from sqlalchemy import inspect, select, text
from test_worker import setup_job

from comfyshop_api.db import Base, make_engine
from comfyshop_api.models import Execution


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
@pytest.mark.parametrize("prompt", [None, "", "历史提示词"], ids=["null", "empty_string", "text"])
def test_legacy_effective_prompt_migration(authenticated, graph, settings, prompt):
    _, task, _ = setup_job(authenticated, graph)
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.attributes["database_url"] = settings.database_dsn
    command.downgrade(config, "46a9c1d380bf")
    engine = authenticated.app.state.engine
    execution = select(Execution.__table__).where(Execution.task_id == task["id"])
    with engine.begin() as db:
        before = db.execute(execution).mappings().one()
        db.exec_driver_sql("ALTER TABLE executions ADD COLUMN effective_prompt TEXT")
        db.execute(
            text("UPDATE executions SET effective_prompt = :prompt WHERE id = :id"),
            {"prompt": prompt, "id": before["id"]},
        )

    if prompt is None:
        command.upgrade(config, "head")
        command.check(config)
    else:
        with pytest.raises(CommandError, match="executions.effective_prompt 存在非空值"):
            command.upgrade(config, "head")

    with engine.connect() as db:
        assert db.execute(execution).mappings().one() == before
        revision = db.exec_driver_sql("SELECT version_num FROM alembic_version").scalar_one()
        columns = {column["name"] for column in inspect(db).get_columns("executions")}
        if prompt is None:
            assert revision == ScriptDirectory.from_config(config).get_current_head()
            assert "effective_prompt" not in columns
        else:
            assert revision == "46a9c1d380bf"
            assert "effective_prompt" in columns
            assert (
                db.exec_driver_sql("SELECT effective_prompt FROM executions").scalar_one() == prompt
            )
