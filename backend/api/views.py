"""Book list projections and current document versions."""

from dataclasses import asdict, dataclass
from typing import Literal

from pydantic import BaseModel

from backend.storage.models import (
    Chapter,
    Entry,
    EntryKind,
    EntryVisibility,
    PendingAction,
    PendingStatus,
    RevisionSource,
    TargetType,
)
from backend.storage.repos import changes, content

type View = Literal["summary", "full"]


class DocumentSummary(BaseModel):
    id: str
    book_id: str
    title: str
    word_count: int
    sort_order: int
    updated_at: str
    revision_token: str


class ChapterSummary(DocumentSummary):
    volume_id: str | None
    summary: str


class EntrySummary(DocumentSummary):
    kind: EntryKind
    category: str
    visibility: EntryVisibility


@dataclass(frozen=True, slots=True, kw_only=True)
class ChapterDetail(Chapter):
    revision_token: str

    @classmethod
    def read(cls, item: Chapter) -> ChapterDetail:
        return cls(**asdict(item), revision_token=changes.document_revision_token(item))


@dataclass(frozen=True, slots=True, kw_only=True)
class EntryDetail(Entry):
    revision_token: str
    word_count: int

    @classmethod
    def read(cls, item: Entry) -> EntryDetail:
        return cls(
            **asdict(item),
            revision_token=changes.document_revision_token(item),
            word_count=content.count_words(item.content),
        )


class ReviewSummary(BaseModel):
    id: str
    book_id: str
    target_type: TargetType
    target_id: str | None
    title: str
    created_at: str


class ProposalSummary(ReviewSummary):
    action: PendingAction
    source: str | None
    status: PendingStatus
    session_id: str | None
    revision_token: str


class RevisionSummary(ReviewSummary):
    source: RevisionSource
    pending_change_id: str | None
