"""官方工作机上报错误码和参数，平台按查看者的语言渲染同一份错误。"""

import json
from functools import cache
from pathlib import Path
from string import Formatter
from typing import TypedDict


class OfficialError(TypedDict):
    code: str
    args: list[str | int]


type ReportedError = str | OfficialError


@cache
def official_messages(language: str) -> dict[str, str]:
    path = Path(__file__).with_name("locales") / f"{language}.json"
    return json.loads(path.read_text(encoding="utf-8"))


_ARGUMENT_COUNTS = {
    code: len({field for _, field, _, _ in Formatter().parse(text) if field is not None})
    for code, text in official_messages("zh").items()
}


def validate_official_error(error: OfficialError) -> OfficialError:
    if _ARGUMENT_COUNTS.get(error["code"]) != len(error["args"]):
        raise ValueError("官方工作机错误码或参数数量无效")
    if any(isinstance(value, str) and len(value) > 2000 for value in error["args"]):
        raise ValueError("官方工作机错误参数过长")
    return error


def render_official_error(error: OfficialError, language: str) -> str:
    return official_messages(language)[error["code"]].format(*error["args"])
