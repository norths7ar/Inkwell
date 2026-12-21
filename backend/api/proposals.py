"""Create and refine draft changes from local writing clients."""

from typing import Annotated, Literal, Self

from fastapi import APIRouter, HTTPException
from pydantic import Field, StringConstraints, ValidationError, model_validator

from backend.agent import pending
from backend.agent.proposals import (
    ChapterEdit,
    EditRequest,
    EntryEdit,
    RevisionToken,
    propose,
)
from backend.api.content import Input, publish_pending, required
from backend.api.runtime import ApiRuntime
from backend.storage.migrations import ensure_transaction
from backend.storage.models import (
    EntryVisibility,
    PendingAction,
    PendingChange,
    TargetType,
    Visibility,
)
from backend.storage.repos import changes, content


class ExternalProposal(Input):
    source: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]

    @model_validator(mode="after")
    def require_new_proposal(self) -> Self:
        if isinstance(self, EntryEdit | ChapterEdit) and self.change_id is not None:
            raise ValueError("Use PATCH to revise an existing proposal")
        return self


class EntryProposal(ExternalProposal, EntryEdit):
    target_type: Literal[TargetType.ENTRY]
    visibility: EntryVisibility = Field(
        default=EntryVisibility.LOCAL, description="仅新建资料时指定初始可见范围。"
    )


class ChapterProposal(ExternalProposal, ChapterEdit):
    target_type: Literal[TargetType.CHAPTER]


class ExternalRevision(EditRequest):
    expected_revision: RevisionToken
    action: Literal[PendingAction.UPDATE, PendingAction.DELETE] | None = None
    category: str = Field(default_factory=str, description="仅新建资料拟稿可改，空串移至未分类。")
    visibility: EntryVisibility = Field(
        default_factory=lambda: EntryVisibility.LOCAL, description="仅新建资料拟稿可改。"
    )


class NewEntryRevision(EntryEdit):
    revisable_attributes = {"category", "visibility"}
    visibility: EntryVisibility = EntryVisibility.LOCAL


def create_router(runtime: ApiRuntime) -> APIRouter:
    router = APIRouter()

    @router.post("/books/{book_id}/pending-changes", status_code=201)
    async def submit(
        book_id: str,
        body: Annotated[EntryProposal | ChapterProposal, Field(discriminator="target_type")],
    ) -> PendingChange:
        with ensure_transaction(runtime.conn, immediate=True) as conn:
            required(content.get_book(conn, book_id))
            try:
                item = propose(
                    conn,
                    book_id,
                    body,
                    scope=Visibility.GLOBAL,
                    source=body.source,
                )
            except PermissionError as exc:
                raise HTTPException(403, str(exc)) from exc
        publish_pending(runtime, item)
        return item

    @router.patch("/pending-changes/{change_id}")
    async def revise(change_id: str, body: ExternalRevision) -> PendingChange:
        with ensure_transaction(runtime.conn, immediate=True) as conn:
            change = required(changes.get_pending_change(conn, change_id))
            if change.target_type == TargetType.CHAPTER:
                model = ChapterEdit
            elif change.action == PendingAction.CREATE:
                model = NewEntryRevision
            else:
                model = EntryEdit
            edit = model.model_validate(
                {**body.model_dump(exclude_unset=True), "change_id": change_id}
            )
            try:
                item = pending.revise(
                    conn, change.book_id, edit, scope=Visibility.GLOBAL, allow_private_creation=True
                )
            except PermissionError as exc:
                raise HTTPException(403, str(exc)) from exc
            except ValidationError:
                raise
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
        publish_pending(runtime, item)
        return item

    return router
