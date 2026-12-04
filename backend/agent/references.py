"""User message reference snapshots, independent of provider wire protocols."""

from __future__ import annotations

from collections.abc import Iterable

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.llm._json import JsonObject
from backend.storage.models import TargetType


class EntityReference(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    target_type: TargetType
    target_id: str = Field(min_length=1)
    selected_text: str | None = Field(default=None, min_length=1)
    start_line: int | None = Field(default=None, ge=1)
    end_line: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def validate_lines(self) -> EntityReference:
        if self.selected_text is None and (
            self.start_line is not None or self.end_line is not None
        ):
            raise ValueError("Line numbers require selected_text")
        if self.end_line is not None and (
            self.start_line is None or self.end_line < self.start_line
        ):
            raise ValueError("end_line requires start_line and must not precede it")
        return self


class ReferenceSnapshot(EntityReference):
    title: str

    def as_json(self) -> JsonObject:
        item: JsonObject = {
            "target_type": self.target_type.value,
            "target_id": self.target_id,
            "title": self.title,
        }
        if self.selected_text is not None:
            item["selected_text"] = self.selected_text
        if self.start_line is not None:
            item["start_line"] = self.start_line
        if self.end_line is not None:
            item["end_line"] = self.end_line
        return item

    def context_text(self) -> str:
        label = "章节" if self.target_type == TargetType.CHAPTER else "设定"
        source = f"{label}：{self.title}\nID：{self.target_id}"
        if self.selected_text is None:
            return f"作者引用的文档（正文请按需使用工具读取）：\n{source}"
        if self.start_line is not None:
            source += f"\n客户端标注行号：{self.start_line}"
            if self.end_line is not None:
                source += f"–{self.end_line}"
        return (
            "作者引用的选中片段（客户端文本快照，可能包含未保存修改，不代表服务器正文）：\n"
            f"{source}\n\n{self.selected_text}"
        )


def reference_keys(
    references: Iterable[EntityReference],
) -> tuple[tuple[TargetType, str, str | None, int | None, int | None], ...]:
    """Compare reference inputs in order without depending on current document titles."""
    return tuple(
        dict.fromkeys(
            (ref.target_type, ref.target_id, ref.selected_text, ref.start_line, ref.end_line)
            for ref in references
        )
    )
