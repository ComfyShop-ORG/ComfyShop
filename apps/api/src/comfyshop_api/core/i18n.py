"""在返回响应时按稳定的消息键渲染平台文案。"""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

from comfyshop_worker_protocol.official_errors import ReportedError, render_official_error
from fastapi import Depends, Request

from comfyshop_api.core.languages import LANGUAGE_COOKIE, LANGUAGES, preferred_language

_directory = Path(__file__).with_name("locales")
SOURCE_LANGUAGE = "zh"
_catalogs: dict[str, dict[str, str]] = {
    code: json.loads((_directory / f"{code}.json").read_text(encoding="utf-8"))
    for code in LANGUAGES
}
_source_keys = {text: key for key, text in _catalogs[SOURCE_LANGUAGE].items()}


@dataclass(frozen=True, slots=True)
class Message:
    key: str
    values: tuple[object, ...]

    def __str__(self) -> str:
        return localize(self, SOURCE_LANGUAGE)


def msg(key: str, *values: object) -> Message:
    return Message(key, values)


def message_from_text(text: str) -> str | Message:
    """解析已保存的标签，以及只携带展示文案的外部依赖错误。"""
    key = _source_keys.get(text)
    return msg(key) if key else text


def localize(text: str | Message, language: str) -> str:
    if isinstance(text, str):
        text = message_from_text(text)
        if isinstance(text, str):
            return text
    template = _catalogs[language][text.key]
    values = tuple(
        localize(value, language) if isinstance(value, Message) else value for value in text.values
    )
    return template.format(*values) if values else template


def localize_task_error(error: ReportedError | None, language: str) -> str | None:
    if isinstance(error, dict):
        return render_official_error(error, language)
    return localize(error, language) if error else None


def request_language(request: Request) -> str:
    saved = request.cookies.get(LANGUAGE_COOKIE)
    if saved and saved in LANGUAGES:
        return saved
    return preferred_language(
        ",".join(request.headers.getlist("accept-language")), request.app.state.default_language
    )


Language = Annotated[str, Depends(request_language)]
