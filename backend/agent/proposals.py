"""Shared edit inputs, validation and proposal construction."""

import json
import sqlite3
from typing import Annotated, ClassVar, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from backend.agent.edits import TextEdit, apply_edits
from backend.storage.models import (
    Chapter,
    Entry,
    EntryKind,
    PendingAction,
    PendingChange,
    TargetType,
    Visibility,
)
from backend.storage.repos.changes import (
    FieldValue,
    create_pending_change,
    document_revision_token,
    resolve_included,
)
from backend.storage.repos.content import get_chapter, get_entry, get_volume

type RevisionToken = Annotated[str, StringConstraints(min_length=64, max_length=64)]

ENTRY_CREATION_FIELDS = {"kind", "category", "visibility"}


class EditFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(default="", description="修改后的标题。")
    content: str = Field(default="", max_length=1_000_000, description="完整正文。")
    edits: list[TextEdit] | None = Field(
        default=None,
        min_length=1,
        max_length=50,
        description="按顺序局部替换，与 content 互斥。",
    )

    @model_validator(mode="after")
    def validate_text(self) -> Self:
        if "title" in self.model_fields_set and not self.title.strip():
            raise ValueError("Empty title")
        if "content" in self.model_fields_set and self.edits is not None:
            raise ValueError("content and edits are mutually exclusive")
        return self


class EditRequest(EditFields):
    expected_document_revision: RevisionToken | None = Field(
        default=None,
        description="修订中重建基线、确认删除或转换类型时另传 preview.document_revision。",
    )
    revert_fields: list[Literal["title", "content"]] = Field(
        default_factory=list,
        description='撤销本建议指定字段的改动，例如 ["title"] 或 ["content"]。',
    )
    restore_draft: bool = Field(default=False, description="用 update 恢复转为删除前的拟稿。")


class DocumentEdit(EditRequest):
    revisable_attributes: ClassVar[set[str]] = set()

    action: PendingAction | None = Field(
        default=None, description="新建议指定 create、update 或 delete；普通修订省略。"
    )
    expected_revision: RevisionToken | None = Field(
        default=None,
        description="文档 update/delete 用正式稿 revision_token；修订用建议 revision_token。",
    )
    target_id: str | None = Field(
        default=None, min_length=1, description="新修改或删除建议的文档 ID。"
    )
    change_id: str | None = Field(
        default=None, min_length=1, description="修订现有建议时的建议 ID。"
    )

    @property
    def document_type(self) -> TargetType:
        return TargetType.ENTRY if isinstance(self, EntryEdit) else TargetType.CHAPTER

    @property
    def supplied_fields(self) -> set[str]:
        supplied = (
            set(EditFields.model_fields) | self.revisable_attributes
        ) & self.model_fields_set
        if self.edits is None:
            supplied.discard("edits")
        return supplied

    @model_validator(mode="after")
    def validate_destination(self) -> Self:
        attributes = self.model_fields_set & (ENTRY_CREATION_FIELDS | {"volume_id"})
        if self.action != PendingAction.CREATE and attributes - self.revisable_attributes:
            raise ValueError("Cannot change these attributes on this proposal")
        if self.change_id is not None:
            self._validate_revision()
        else:
            self._validate_proposal()
        return self

    def _validate_proposal(self) -> None:
        if self.expected_document_revision is not None or self.revert_fields or self.restore_draft:
            raise ValueError("Rebasing or restoring requires an existing proposal")
        if self.action is None:
            raise ValueError("A new proposal requires an action")
        if self.action == PendingAction.CREATE:
            if self.target_id is not None or self.expected_revision is not None:
                raise ValueError("New documents cannot have a target or revision")
            if not {"title", "content"} <= self.supplied_fields or self.edits is not None:
                raise ValueError("Creating a document requires title and content")
        else:
            if self.target_id is None or self.expected_revision is None:
                raise ValueError("Updating or deleting requires target_id and expected_revision")
            if self.action == PendingAction.DELETE and self.supplied_fields:
                raise ValueError("Deletion cannot include draft fields")
            if self.action == PendingAction.UPDATE and not self.supplied_fields:
                raise ValueError("No changes supplied")

    def _validate_revision(self) -> None:
        if self.target_id is not None or self.expected_revision is None:
            raise ValueError(
                "Revision uses change_id and requires the proposal's expected_revision"
            )
        if self.action == PendingAction.CREATE:
            raise ValueError("An existing proposal cannot be converted to a creation")
        if self.action == PendingAction.DELETE:
            if self.expected_document_revision is None:
                raise ValueError("Deletion requires the current preview.document_revision")
            if self.supplied_fields or self.revert_fields or self.restore_draft:
                raise ValueError("Deletion cannot include a draft")
        elif self.restore_draft:
            if (
                self.action != PendingAction.UPDATE
                or self.expected_document_revision is None
                or self.supplied_fields
                or self.revert_fields
            ):
                raise ValueError("Restore the previous draft with action=update and both revisions")
        elif not (self.supplied_fields or self.revert_fields or self.expected_document_revision):
            raise ValueError("No changes supplied")
        reset = set(self.revert_fields)
        if reset & self.supplied_fields or ("content" in reset and self.edits is not None):
            raise ValueError("Cannot set and revert the same field")

    def edited_content(self, before: str) -> str:
        if self.edits is not None:
            return apply_edits(before, self.edits)
        return self.content if "content" in self.supplied_fields else before


class EntryEdit(DocumentEdit):
    kind: EntryKind = Field(default=EntryKind.NOTE, description="仅新建时指定资料类型。")
    category: str = Field(default="", description="仅新建时指定初始分类。")


class ChapterEdit(DocumentEdit):
    volume_id: str | None = Field(default=None, description="仅新建时指定初始分卷 ID。")


def get_target(
    conn: sqlite3.Connection, book_id: str, target_type: TargetType, target_id: str
) -> Entry | Chapter | None:
    target = (
        get_entry(conn, target_id)
        if target_type == TargetType.ENTRY
        else get_chapter(conn, target_id)
    )
    return target if target is not None and target.book_id == book_id else None


def propose(
    conn: sqlite3.Connection,
    book_id: str,
    args: EntryEdit | ChapterEdit,
    *,
    scope: Visibility,
    session_id: str | None = None,
    run_id: str | None = None,
    source: str | None = None,
) -> PendingChange:
    action = args.action
    if args.change_id is not None or action is None:
        raise ValueError("Use the existing proposal revision flow")
    before_content = ""
    title = args.title
    attrs: dict[str, FieldValue] = {}
    if action == PendingAction.CREATE:
        if isinstance(args, EntryEdit):
            attrs = args.model_dump(mode="json", include=ENTRY_CREATION_FIELDS)
        elif args.volume_id is not None:
            volume = get_volume(conn, args.volume_id)
            if volume is None or volume.book_id != book_id:
                raise LookupError(f"Volume not found in current book: {args.volume_id}")
            attrs["volume_id"] = args.volume_id
    else:
        target = get_target(conn, book_id, args.document_type, args.target_id or "")
        if target is None:
            raise LookupError("Proposal target unavailable in current book")
        if isinstance(target, Entry) and not scope.allows(target.visibility):
            raise PermissionError("Entry is outside the allowed visibility scope")
        if args.expected_revision != document_revision_token(target):
            raise ValueError("Document changed; read it again before proposing")
        before_content = target.content
        if "title" not in args.supplied_fields:
            title = target.title
    if source is not None:
        attrs["source"] = source
    change = create_pending_change(
        conn,
        book_id=book_id,
        session_id=session_id,
        run_id=run_id,
        target_type=args.document_type,
        target_id=args.target_id,
        action=action,
        title=title,
        before_content=before_content,
        after_content="" if action == PendingAction.DELETE else args.edited_content(before_content),
        payload_json=json.dumps(attrs, ensure_ascii=False),
    )
    return resolve_included(conn, change)
