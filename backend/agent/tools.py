"""Unified tool contract, concise validation errors, and M0 core novel-writing tools."""

from __future__ import annotations

import json
from collections.abc import Callable
from contextlib import closing
from dataclasses import asdict, dataclass
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

from backend.agent import pending
from backend.agent.proposals import ChapterEdit, EntryEdit, propose
from backend.llm._json import JsonObject, coerce_json_value
from backend.llm.types import ToolSpec
from backend.storage.db import Database
from backend.storage.migrations import ensure_transaction
from backend.storage.models import (
    EntryKind,
    EntryVisibility,
    PendingChange,
    PendingStatus,
    SessionMode,
    TargetType,
    Visibility,
)
from backend.storage.repos.changes import (
    PendingExists,
    document_revision_token,
    get_pending_change,
    list_pending_changes,
    with_preview,
)
from backend.storage.repos.content import (
    get_chapter,
    get_entry,
    list_chapters,
    list_entries,
    list_volumes,
    search_book_content,
)
from backend.storage.repos.sessions import get_session

_MAX_VALIDATION_INPUT_PREVIEW = 120


@dataclass(frozen=True, slots=True)
class ToolFailure:
    code: str
    message: str

    def to_json(self) -> str:
        return json.dumps(
            {"ok": False, "error": {"code": self.code, "message": self.message}},
            ensure_ascii=False,
        )


def _format_input_preview(value: object) -> str:
    if isinstance(value, dict):
        keys = ", ".join(sorted(str(k) for k in value))
        return f"<object keys=[{keys}]>"
    if isinstance(value, (list, tuple, set)):
        return f"<{type(value).__name__} length={len(value)}>"
    if isinstance(value, str) and len(value) > _MAX_VALIDATION_INPUT_PREVIEW:
        return f"<string length={len(value)} preview={value[:_MAX_VALIDATION_INPUT_PREVIEW]!r}...>"
    text = repr(value)
    if len(text) > _MAX_VALIDATION_INPUT_PREVIEW:
        return text[:_MAX_VALIDATION_INPUT_PREVIEW] + "..."
    return text


def _format_validation_error(exc: ValidationError) -> str:
    details: list[str] = []
    for item in exc.errors():
        loc = ".".join(str(part) for part in item.get("loc", ())) or "<root>"
        msg = " ".join(str(item.get("msg", "Validation error")).split())
        detail = f"{loc}: {msg}"
        if "input" in item:
            raw_input: object = item["input"]
            detail += f" (got {_format_input_preview(raw_input)})"
        details.append(detail)
    if not details:
        return "参数校验失败"
    return f"参数校验失败（{len(details)} 处）:\n" + "\n".join(f"- {d}" for d in details)


@dataclass(frozen=True, slots=True)
class ToolContext:
    db: Database
    book_id: str
    session_id: str
    run_id: str
    visibility_scope: Visibility


@dataclass(frozen=True, slots=True)
class ToolExecutionResult:
    content: str
    is_error: bool = False
    created_change: PendingChange | None = None
    suspend_question: tuple[str, tuple[str, ...]] | None = None
    updated_change: PendingChange | None = None


@dataclass(frozen=True, slots=True)
class BoundTool:
    name: str
    description: str
    input_schema: JsonObject
    read_only: bool
    runner: Callable[[ToolContext, str], ToolExecutionResult]

    def execute(self, ctx: ToolContext, raw_arguments_json: str) -> ToolExecutionResult:
        return self.runner(ctx, raw_arguments_json)

    def to_spec(self) -> ToolSpec:
        return ToolSpec(
            name=self.name,
            description=self.description,
            input_schema=self.input_schema,
        )


def _bind_tool[ArgsT: BaseModel](
    *,
    name: str,
    description: str,
    args_model: type[ArgsT],
    read_only: bool,
    handler: Callable[[ToolContext, ArgsT], ToolExecutionResult],
) -> BoundTool:
    raw_schema: object = args_model.model_json_schema()
    schema_val = coerce_json_value(raw_schema)
    if not isinstance(schema_val, dict):
        raise TypeError(f"Expected dict JSON schema for tool {name}")

    def run(ctx: ToolContext, raw_arguments_json: str) -> ToolExecutionResult:
        raw_text = raw_arguments_json.strip() or "{}"
        try:
            parsed = args_model.model_validate_json(raw_text)
        except ValidationError as exc:
            failure = ToolFailure("validation_error", _format_validation_error(exc))
            return ToolExecutionResult(content=failure.to_json(), is_error=True)

        try:
            return handler(ctx, parsed)
        except Exception as exc:
            failure = ToolFailure("execution_error", str(exc) or type(exc).__name__)
            return ToolExecutionResult(content=failure.to_json(), is_error=True)

    return BoundTool(
        name=name,
        description=description,
        input_schema=schema_val,
        read_only=read_only,
        runner=run,
    )


def _ok(payload: object) -> ToolExecutionResult:
    return ToolExecutionResult(
        content=json.dumps({"ok": True, "data": payload}, ensure_ascii=False)
    )


def _err(code: str, message: str) -> ToolExecutionResult:
    return ToolExecutionResult(content=ToolFailure(code, message).to_json(), is_error=True)


# ---------------------------------------------------------------------------
# Argument schemas
# ---------------------------------------------------------------------------


class _ListChaptersArgs(BaseModel):
    volume_id: str | None = Field(
        default=None, description="可选分卷 ID；省略时返回全书分卷与章节目录。"
    )


class _ReadChapterArgs(BaseModel):
    chapter_id: str = Field(min_length=1, description="要读取的章节 ID。")


class _ReadSummariesArgs(BaseModel):
    chapter_ids: list[str] | None = Field(
        default=None,
        description="可选章节 ID 列表；省略时返回全书已有摘要的章节概况。",
    )


class _ReadEntriesArgs(BaseModel):
    kind: EntryKind | None = Field(
        default=None,
        description="可选条目类型：character（人物）、world（世界观）、outline（提纲）或 note（笔记）。",
    )
    entry_id: str | None = Field(default=None, description="可选条目 ID，用于读取单条完整内容。")


class _SearchContentArgs(BaseModel):
    query: str = Field(min_length=1, description="检索关键词（1 字以上，支持中文与英文）。")
    limit: int = Field(default=10, ge=1, le=50, description="最多返回条数，范围 1 到 50。")


class _AskUserArgs(BaseModel):
    question: str = Field(min_length=1, description="向作者提出的明确问题。")
    options: list[str] = Field(default_factory=list, description="可选建议选项列表。")


class _ListPendingArgs(BaseModel):
    scope: Literal["session", "book"] = "session"


class _ReadPendingArgs(BaseModel):
    change_id: str = Field(min_length=1)


# ---------------------------------------------------------------------------
# Tool handlers
# ---------------------------------------------------------------------------


def _handle_list_chapters(ctx: ToolContext, args: _ListChaptersArgs) -> ToolExecutionResult:
    with closing(ctx.db.connect()) as conn:
        volumes = list_volumes(conn, ctx.book_id)
        chapters = list_chapters(conn, ctx.book_id, volume_id=args.volume_id)
    return _ok(
        {
            "volumes": [
                {"id": v.id, "title": v.title, "sort_order": v.sort_order} for v in volumes
            ],
            "chapters": [
                {
                    "id": ch.id,
                    "volume_id": ch.volume_id,
                    "title": ch.title,
                    "word_count": ch.word_count,
                    "sort_order": ch.sort_order,
                    "has_summary": bool(ch.summary.strip()),
                }
                for ch in chapters
            ],
        }
    )


def _handle_read_chapter(ctx: ToolContext, args: _ReadChapterArgs) -> ToolExecutionResult:
    with closing(ctx.db.connect()) as conn:
        ch = get_chapter(conn, args.chapter_id)
    if ch is None or ch.book_id != ctx.book_id:
        return _err("not_found", f"Chapter not found in current book: {args.chapter_id}")
    return _ok(
        {
            "id": ch.id,
            "volume_id": ch.volume_id,
            "title": ch.title,
            "summary": ch.summary,
            "sort_order": ch.sort_order,
            "word_count": ch.word_count,
            "content": ch.content,
            "revision_token": document_revision_token(ch),
            "updated_at": ch.updated_at,
        }
    )


def _handle_read_summaries(ctx: ToolContext, args: _ReadSummariesArgs) -> ToolExecutionResult:
    wanted = set(args.chapter_ids) if args.chapter_ids is not None else None
    with closing(ctx.db.connect()) as conn:
        chapters = list_chapters(conn, ctx.book_id)
    items = [
        {
            "id": ch.id,
            "volume_id": ch.volume_id,
            "title": ch.title,
            "summary": ch.summary,
            "word_count": ch.word_count,
        }
        for ch in chapters
        if (wanted is None or ch.id in wanted) and (wanted is not None or ch.summary.strip())
    ]
    return _ok({"summaries": items})


def _handle_read_entries(ctx: ToolContext, args: _ReadEntriesArgs) -> ToolExecutionResult:
    with closing(ctx.db.connect()) as conn:
        if args.entry_id is not None:
            entry = get_entry(conn, args.entry_id)
            if entry is None or entry.book_id != ctx.book_id:
                return _err("not_found", f"Entry not found in current book: {args.entry_id}")
            if not ctx.visibility_scope.allows(entry.visibility):
                return _err("forbidden", "Entry is outside session visibility scope")
            return _ok(
                {
                    "id": entry.id,
                    "kind": entry.kind.value,
                    "title": entry.title,
                    "category": entry.category,
                    "visibility": entry.visibility.value,
                    "meta_json": entry.meta_json,
                    "sort_order": entry.sort_order,
                    "content": entry.content,
                    "revision_token": document_revision_token(entry),
                }
            )

        visibility_filter = (
            EntryVisibility.LOCAL if ctx.visibility_scope == Visibility.LOCAL else None
        )
        entries = list_entries(conn, ctx.book_id, kind=args.kind, visibility=visibility_filter)
    return _ok(
        {
            "entries": [
                {
                    "id": e.id,
                    "kind": e.kind.value,
                    "title": e.title,
                    "category": e.category,
                    "visibility": e.visibility.value,
                    "meta_json": e.meta_json,
                    "sort_order": e.sort_order,
                    "content": e.content,
                    "revision_token": document_revision_token(e),
                }
                for e in entries
                if ctx.visibility_scope.allows(e.visibility)
            ]
        }
    )


def _handle_search_content(ctx: ToolContext, args: _SearchContentArgs) -> ToolExecutionResult:
    with closing(ctx.db.connect()) as conn:
        hits = search_book_content(
            conn,
            ctx.book_id,
            args.query,
            entry_scope=ctx.visibility_scope,
            limit=args.limit,
        )
    return _ok(
        {
            "hits": [
                {
                    "target_type": hit.target_type.value,
                    "target_id": hit.target_id,
                    "title": hit.title,
                    "snippet": hit.snippet,
                }
                for hit in hits
            ]
        }
    )


def _handle_propose_edit(ctx: ToolContext, args: EntryEdit | ChapterEdit) -> ToolExecutionResult:
    with closing(ctx.db.connect()) as conn:
        try:
            with ensure_transaction(conn, immediate=True):
                session = get_session(conn, ctx.session_id)
                if (
                    session is None
                    or session.book_id != ctx.book_id
                    or session.mode == SessionMode.REVIEW
                    or (
                        session.mode == SessionMode.DISCUSS
                        and args.document_type == TargetType.CHAPTER
                    )
                ):
                    return _err("forbidden", "Current mode cannot edit this proposal type")
                if args.change_id is not None:
                    updated = pending.revise(conn, ctx.book_id, args, scope=ctx.visibility_scope)
                    return ToolExecutionResult(
                        content=_ok(_pending_data(updated, ctx.visibility_scope)).content,
                        updated_change=updated,
                    )
                change = propose(
                    conn,
                    ctx.book_id,
                    args,
                    scope=ctx.visibility_scope,
                    session_id=ctx.session_id,
                    run_id=ctx.run_id,
                )
        except PendingExists as exc:
            existing = get_pending_change(conn, exc.change_id)
            if existing is not None and pending.visible(
                conn, existing, ctx.book_id, ctx.visibility_scope
            ):
                return _err(
                    "conflict",
                    f"该文档已有建议供审阅，先用 read_pending_change 读取 change_id={exc.change_id}，再用同一编辑工具传 change_id 修订。",
                )
            return _err("conflict", "该文档已有建议供审阅，无法提交另一份。")
        except PermissionError as exc:
            return _err("forbidden", str(exc))
        except LookupError as exc:
            return _err("not_found", str(exc))
        except ValueError as exc:
            return _err("conflict" if args.change_id is not None else "validation_error", str(exc))
    return ToolExecutionResult(
        content=json.dumps(
            {
                "ok": True,
                "pending_change_id": change.id,
                "status": change.status.value,
                "target_type": change.target_type.value,
                "action": change.action.value,
            },
            ensure_ascii=False,
        ),
        created_change=change,
    )


def _handle_ask_user(_ctx: ToolContext, args: _AskUserArgs) -> ToolExecutionResult:
    return ToolExecutionResult(
        content=json.dumps(
            {"ok": True, "status": "waiting_user", "question": args.question},
            ensure_ascii=False,
        ),
        suspend_question=(args.question, tuple(args.options)),
    )


def _pending_data(change: PendingChange, scope: Visibility) -> dict[str, object]:
    return {
        **asdict(change),
        "payload_json": change.public_payload(),
        "has_previous_draft": pending.previous_draft(change, scope) is not None,
    }


def _handle_list_pending(ctx: ToolContext, args: _ListPendingArgs) -> ToolExecutionResult:
    with closing(ctx.db.connect()) as conn:
        changes = list_pending_changes(conn, ctx.book_id, status=PendingStatus.PENDING)
        items = [
            {
                "id": item.id,
                "session_id": item.session_id,
                "target_type": item.target_type,
                "target_id": item.target_id,
                "action": item.action,
                "title": item.title,
                "revision_token": item.revision_token,
            }
            for item in changes
            if (args.scope == "book" or item.session_id == ctx.session_id)
            and pending.visible(conn, item, ctx.book_id, ctx.visibility_scope)
        ]
    return _ok({"changes": items})


def _handle_read_pending(ctx: ToolContext, args: _ReadPendingArgs) -> ToolExecutionResult:
    with closing(ctx.db.connect()) as conn:
        change = get_pending_change(conn, args.change_id)
        if change is None or not pending.visible(conn, change, ctx.book_id, ctx.visibility_scope):
            return _err("not_found", "Proposal not found in current visible book content")
        if change.status != PendingStatus.PENDING:
            return _err("conflict", "Proposal is no longer pending")
        return _ok(_pending_data(with_preview(conn, change), ctx.visibility_scope))


# ---------------------------------------------------------------------------
# Tool registry & mode binding
# ---------------------------------------------------------------------------

LIST_CHAPTERS_TOOL = _bind_tool(
    name="list_chapters",
    description="列出当前书籍的分卷与章节目录（不含正文），用于定位章节 ID 与字数。",
    args_model=_ListChaptersArgs,
    read_only=True,
    handler=_handle_list_chapters,
)

READ_CHAPTER_TOOL = _bind_tool(
    name="read_chapter",
    description="读取当前书籍指定章节的完整正文与摘要；可使用作者引用或 list_chapters 提供的 chapter_id。",
    args_model=_ReadChapterArgs,
    read_only=True,
    handler=_handle_read_chapter,
)

READ_SUMMARIES_TOOL = _bind_tool(
    name="read_summaries",
    description="批量读取当前书籍各章节摘要；只读，用于快速回顾前情。",
    args_model=_ReadSummariesArgs,
    read_only=True,
    handler=_handle_read_summaries,
)

READ_ENTRIES_TOOL = _bind_tool(
    name="read_entries",
    description="读取当前可见范围内的人物、世界观、提纲或笔记条目；只读。",
    args_model=_ReadEntriesArgs,
    read_only=True,
    handler=_handle_read_entries,
)

SEARCH_CONTENT_TOOL = _bind_tool(
    name="search_content",
    description="在当前书籍可见章节与设定中按关键词检索匹配片段；只读。",
    args_model=_SearchContentArgs,
    read_only=True,
    handler=_handle_search_content,
)

_EDIT_CONTRACT = (
    " 新建时一次指定类型和归属。后续仅修改标题或正文。用 target_id 新提修改或删除，expected_revision 取正式稿的 revision_token。"
    " 已有建议先 read_pending_change，再用 change_id 和建议 revision_token 修订同一条，普通修订省略 action。"
    " edits 在当前拟稿上局部替换；未传字段保留，用 revert_fields 撤销单个字段。"
    " 重建基线或转换类型另传 expected_document_revision=preview.document_revision。正文冲突时提交保留作者修改的完整 content；标题冲突时提交最终标题或撤销改名。"
    " 仅在作者明确要求删除整个文档时使用 action=delete，不传拟稿字段；恢复转为删除前的拟稿用 action=update、restore_draft=true 和两个版本。"
)

PROPOSE_ENTRY_EDIT_TOOL = _bind_tool(
    name="propose_entry_edit",
    description="创建或修订人物、世界观、提纲或笔记的编辑建议。" + _EDIT_CONTRACT,
    args_model=EntryEdit,
    read_only=False,
    handler=_handle_propose_edit,
)

PROPOSE_CHAPTER_EDIT_TOOL = _bind_tool(
    name="propose_chapter_edit",
    description="创建或修订章节的编辑建议。" + _EDIT_CONTRACT,
    args_model=ChapterEdit,
    read_only=False,
    handler=_handle_propose_edit,
)

ASK_USER_TOOL = _bind_tool(
    name="ask_user",
    description="存在创作分歧或缺失关键前提时向作者提问，调用后会暂停本轮等待回答。",
    args_model=_AskUserArgs,
    read_only=False,
    handler=_handle_ask_user,
)

LIST_PENDING_CHANGES_TOOL = _bind_tool(
    name="list_pending_changes",
    description="列出当前会话或全书可见且尚未审阅处理的建议概要，不读取正式正文。",
    args_model=_ListPendingArgs,
    read_only=True,
    handler=_handle_list_pending,
)
READ_PENDING_CHANGE_TOOL = _bind_tool(
    name="read_pending_change",
    description="修订前读取建议的原文、拟稿、revision_token 及 preview 中的当前稿、合并结果或冲突。",
    args_model=_ReadPendingArgs,
    read_only=True,
    handler=_handle_read_pending,
)
_PENDING_TOOLS = (LIST_PENDING_CHANGES_TOOL, READ_PENDING_CHANGE_TOOL)

_READ_ONLY_TOOLS: tuple[BoundTool, ...] = (
    LIST_CHAPTERS_TOOL,
    READ_CHAPTER_TOOL,
    READ_SUMMARIES_TOOL,
    READ_ENTRIES_TOOL,
    SEARCH_CONTENT_TOOL,
)

_MODE_TOOLS: dict[SessionMode, tuple[BoundTool, ...]] = {
    SessionMode.REVIEW: _READ_ONLY_TOOLS,
    SessionMode.DISCUSS: (
        *_READ_ONLY_TOOLS,
        PROPOSE_ENTRY_EDIT_TOOL,
        *_PENDING_TOOLS,
        ASK_USER_TOOL,
    ),
    SessionMode.WRITE: (
        *_READ_ONLY_TOOLS,
        PROPOSE_ENTRY_EDIT_TOOL,
        PROPOSE_CHAPTER_EDIT_TOOL,
        *_PENDING_TOOLS,
        ASK_USER_TOOL,
    ),
}


def tools_for_mode(mode: SessionMode) -> tuple[BoundTool, ...]:
    """Return the fixed set of tools permitted for a SessionMode."""
    return _MODE_TOOLS[mode]
