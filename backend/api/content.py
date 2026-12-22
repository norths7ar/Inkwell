"""REST access to the writing workspace and its review history."""

from __future__ import annotations

import base64
import logging
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from backend.api import views
from backend.api.runtime import ApiRuntime
from backend.storage.ids import new_id
from backend.storage.migrations import ensure_transaction
from backend.storage.models import (
    NEW_CHAPTER_TITLE,
    NEW_ENTRY_TITLES,
    Book,
    Chapter,
    Entry,
    EntryFolder,
    EntryKind,
    EntryVisibility,
    PendingAction,
    PendingChange,
    PendingStatus,
    Revision,
    SearchPage,
    TargetType,
    Visibility,
    Volume,
)
from backend.storage.repos import changes, content
from backend.storage.repos.content import UNSET, Unset


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CoverInput(Input):
    media_type: str
    data: str


class BookInput(Input):
    title: str = Field(default="未命名作品", min_length=1)
    description: str = ""
    rules_markdown: str = ""
    default_visibility: Visibility = Visibility.LOCAL
    cover: CoverInput | None = None


class OrderedInput(Input):
    sort_order: int = Field(
        default_factory=int, description="省略时新建按目录规则定位，修改时保留原顺序。"
    )

    @property
    def supplied_order(self) -> int | Unset:
        return supplied(self, "sort_order", self.sort_order)


class VolumeInput(OrderedInput):
    title: str = Field(default="未命名分卷", min_length=1)
    description: str = ""


class ChapterInput(OrderedInput):
    title: str = Field(default=NEW_CHAPTER_TITLE, min_length=1, pattern=r"\S")
    content: str = ""
    summary: str = ""
    volume_id: str | None = None


class ConditionalUpdate(Input):
    expected_revision: str | None = Field(
        default=None,
        min_length=64,
        max_length=64,
        description="外部整理时传入所读对象的 revision_token。",
    )

    def check_revision(self, item: Book | Volume | EntryFolder | Chapter | Entry) -> None:
        if (
            "expected_revision" in self.model_fields_set
            and self.expected_revision != views.revision_token(item)
        ):
            raise HTTPException(409, "内容已更新，请重新读取并核对后再修改。")


class ChapterMoveInput(ConditionalUpdate):
    volume_id: str | None
    before_id: str | None = None


class EntryInput(OrderedInput):
    kind: EntryKind = EntryKind.NOTE
    title: str = Field(
        default_factory=lambda data: NEW_ENTRY_TITLES[data["kind"]], min_length=1, pattern=r"\S"
    )
    category: str = ""
    content: str = ""
    visibility: EntryVisibility = EntryVisibility.LOCAL
    meta_json: str = "{}"


class DocumentBaseline(Input):
    title: str
    content: str


class DocumentSaveInput(DocumentBaseline):
    title: str = Field(min_length=1, pattern=r"\S")
    base: DocumentBaseline
    mode: Literal["auto", "manual"]


class EntryFolderInput(OrderedInput):
    kind: EntryKind = EntryKind.NOTE
    title: str = Field(default="未命名文件夹", min_length=1)
    description: str = ""


class BookPatch(BookInput, ConditionalUpdate):
    pass


class ChapterPatch(ChapterInput, ConditionalUpdate):
    pass


class EntryPatch(EntryInput, ConditionalUpdate):
    pass


class VolumePatch(VolumeInput, ConditionalUpdate):
    pass


class FolderPatch(EntryFolderInput, ConditionalUpdate):
    pass


type TrashKind = Literal["chapter", "entry", "suggestion"]


class TrashRestoreInput(Input):
    target_type: TrashKind
    target_id: str = Field(min_length=1)
    expected_revision: str | None = None


class TrashPayload(BaseModel):
    chapters: list[Chapter]
    entries: list[Entry]
    rejected_changes: list[PendingChange]


class BatchChangesInput(Input):
    change_ids: list[str] | None = Field(default=None, min_length=1, max_length=1000)


class BatchChangesResult(BaseModel):
    changes: list[PendingChange]
    count: int


class PendingResolveInput(Input):
    expected_revision: str | None = None


class PendingApplyInput(Input):
    expected_revision: str = Field(min_length=1)
    expected_document_revision: str | None = None
    content: str | None = None
    confirm_conflict: bool = False


class RestoreInput(Input):
    revision_id: str = Field(min_length=1)


class RestoreResult(BaseModel):
    target: Chapter | Entry
    revision: Revision


def supplied[T](body: BaseModel, name: str, value: T) -> T | Unset:
    return value if name in body.model_fields_set else UNSET


def required[T](value: T | None) -> T:
    if value is None:
        raise HTTPException(404, "Resource not found")
    return value


_COVER_MIME_TO_EXT: dict[str, str] = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}
_COVER_EXT_TO_MIME: dict[str, str] = {ext: mime for mime, ext in _COVER_MIME_TO_EXT.items()}
_MAX_COVER_BYTES = 5 * 1024 * 1024
_MAX_ENCODED_COVER_LENGTH = 4 * ((_MAX_COVER_BYTES + 2) // 3)
_logger = logging.getLogger(__name__)


def cover_extension(media_type: str) -> str:
    ext = _COVER_MIME_TO_EXT.get(media_type)
    if ext is None:
        raise HTTPException(415, "Cover must be JPEG, PNG, or WebP")
    return ext


def decode_cover(cover: CoverInput | None) -> tuple[str, bytes] | None:
    if cover is None:
        return None
    ext = cover_extension(cover.media_type)
    if len(cover.data) > _MAX_ENCODED_COVER_LENGTH:
        raise HTTPException(413, "Cover file exceeds 5 MB")
    try:
        raw = base64.b64decode(cover.data, validate=True)
    except ValueError as exc:
        raise HTTPException(400, "Cover data is not valid base64") from exc
    if len(raw) > _MAX_COVER_BYTES:
        raise HTTPException(413, "Cover file exceeds 5 MB")
    if not raw:
        raise HTTPException(400, "Cover file is empty")
    return ext, raw


def publish_pending(runtime: ApiRuntime, item: PendingChange) -> None:
    applied_deletion = item.status == PendingStatus.APPLIED and item.action == PendingAction.DELETE
    runtime.events.publish(
        "content_changed",
        {
            "book_id": item.book_id,
            "session_id": item.session_id,
            "run_id": item.run_id,
            "resource": "trash" if applied_deletion else "pending_change",
            "resource_id": item.id,
            "target_id": item.target_id,
        },
    )


def create_router(runtime: ApiRuntime) -> APIRouter:
    router = APIRouter()
    covers_dir = runtime.config.attachments_dir / "covers"

    def remove_cover_file(cover_path: str) -> None:
        if not cover_path:
            return
        target = covers_dir / Path(cover_path).name
        try:
            target.unlink(missing_ok=True)
        except OSError:
            _logger.warning("Could not remove unused cover %s", target, exc_info=True)

    @contextmanager
    def staged_cover(book_id: str, replacement: tuple[str, bytes] | None) -> Iterator[str]:
        if replacement is None:
            yield ""
            return
        ext, raw = replacement
        covers_dir.mkdir(parents=True, exist_ok=True)
        filename = f"{book_id}-{new_id()}{ext}"
        try:
            (covers_dir / filename).write_bytes(raw)
            yield filename
        except BaseException:
            remove_cover_file(filename)
            raise

    def changed(book_id: str, resource: str, resource_id: str) -> None:
        runtime.events.publish(
            "content_changed",
            {
                "book_id": book_id,
                "resource": resource,
                "resource_id": resource_id,
            },
        )

    def check_volume(book_id: str, volume_id: str | None) -> None:
        if (
            volume_id is not None
            and required(content.get_volume(runtime.conn, volume_id)).book_id != book_id
        ):
            raise HTTPException(409, "Volume belongs to another book")

    def revision(item: Chapter | Entry) -> None:
        changes.record_content_revision(runtime.conn, item)

    def save_document(
        target_type: TargetType, target_id: str, body: DocumentSaveInput
    ) -> views.ChapterDetail | views.EntryDetail:
        try:
            item, did_change = changes.save_document(
                runtime.conn,
                target_type,
                target_id,
                title=body.title,
                content=body.content,
                base_title=body.base.title,
                base_content=body.base.content,
                manual=body.mode == "manual",
            )
        except changes.DocumentConflict as exc:
            raise HTTPException(409, "文档已更新，请重新加载后再保存") from exc
        except LookupError as exc:
            raise HTTPException(404, "Resource not found") from exc
        if did_change:
            changed(item.book_id, target_type.value, item.id)
        return (
            views.ChapterDetail.read(item)
            if isinstance(item, Chapter)
            else views.EntryDetail.read(item)
        )

    @router.get("/books")
    async def books() -> list[views.BookDetail]:
        return [views.BookDetail.read(item) for item in content.list_books(runtime.conn)]

    @router.get("/books/{book_id}/activity")
    async def book_activity(book_id: str) -> content.BookActivity:
        required(content.get_book(runtime.conn, book_id))
        return content.book_activity(runtime.conn, book_id)

    @router.post("/books", status_code=201)
    async def add_book(body: BookInput) -> views.BookDetail:
        book_id = new_id()
        with (
            staged_cover(book_id, decode_cover(body.cover)) as cover_path,
            runtime.conn,
            ensure_transaction(runtime.conn),
        ):
            item = content.create_book(
                runtime.conn,
                book_id=book_id,
                title=body.title,
                description=body.description,
                rules_markdown=body.rules_markdown,
                default_visibility=body.default_visibility,
                cover_path=cover_path,
            )
        changed(item.id, "book", item.id)
        return views.BookDetail.read(item)

    @router.get("/books/{book_id}")
    async def book(book_id: str) -> views.BookDetail:
        return views.BookDetail.read(required(content.get_book(runtime.conn, book_id)))

    @router.patch("/books/{book_id}")
    async def edit_book(book_id: str, body: BookPatch) -> views.BookDetail:
        with (
            staged_cover(book_id, decode_cover(body.cover)) as cover_path,
            runtime.conn,
            ensure_transaction(runtime.conn, immediate=True),
        ):
            existing = required(content.get_book(runtime.conn, book_id))
            body.check_revision(existing)
            item = content.update_book(
                runtime.conn,
                book_id,
                title=supplied(body, "title", body.title),
                description=supplied(body, "description", body.description),
                rules_markdown=supplied(body, "rules_markdown", body.rules_markdown),
                default_visibility=supplied(body, "default_visibility", body.default_visibility),
                cover_path=supplied(body, "cover", cover_path),
            )
        if item.cover_path != existing.cover_path:
            remove_cover_file(existing.cover_path)
        changed(book_id, "book", book_id)
        return views.BookDetail.read(item)

    @router.delete("/books/{book_id}", status_code=204)
    async def remove_book(book_id: str) -> Response:
        existing = required(content.get_book(runtime.conn, book_id))
        runtime.ensure_book_idle(book_id)
        content.delete_book(runtime.conn, book_id)
        remove_cover_file(existing.cover_path)
        changed(book_id, "book", book_id)
        return Response(status_code=204)

    @router.get("/books/{book_id}/cover")
    async def get_book_cover(book_id: str) -> FileResponse:
        existing = required(content.get_book(runtime.conn, book_id))
        if not existing.cover_path:
            raise HTTPException(404, "Cover not found")
        target = covers_dir / Path(existing.cover_path).name
        if not target.is_file():
            raise HTTPException(404, "Cover not found")
        media_type = _COVER_EXT_TO_MIME.get(target.suffix.lower(), "application/octet-stream")
        return FileResponse(target, media_type=media_type, headers={"Cache-Control": "no-cache"})

    @router.get("/books/{book_id}/volumes")
    async def volumes(book_id: str) -> list[views.VolumeDetail]:
        required(content.get_book(runtime.conn, book_id))
        return [
            views.VolumeDetail.read(item) for item in content.list_volumes(runtime.conn, book_id)
        ]

    @router.post("/books/{book_id}/volumes", status_code=201)
    async def add_volume(book_id: str, body: VolumeInput) -> views.VolumeDetail:
        required(content.get_book(runtime.conn, book_id))
        item = content.create_volume(
            runtime.conn,
            book_id=book_id,
            title=body.title,
            description=body.description,
            sort_order=body.supplied_order,
        )
        changed(book_id, "volume", item.id)
        return views.VolumeDetail.read(item)

    @router.get("/volumes/{volume_id}")
    async def volume(volume_id: str) -> views.VolumeDetail:
        return views.VolumeDetail.read(required(content.get_volume(runtime.conn, volume_id)))

    @router.patch("/volumes/{volume_id}")
    async def edit_volume(volume_id: str, body: VolumePatch) -> views.VolumeDetail:
        with ensure_transaction(runtime.conn, immediate=True):
            body.check_revision(required(content.get_volume(runtime.conn, volume_id)))
            item = content.update_volume(
                runtime.conn,
                volume_id,
                title=supplied(body, "title", body.title),
                description=supplied(body, "description", body.description),
                sort_order=body.supplied_order,
            )
        changed(item.book_id, "volume", item.id)
        return views.VolumeDetail.read(item)

    @router.delete("/volumes/{volume_id}", status_code=204)
    async def remove_volume(volume_id: str) -> Response:
        item = required(content.get_volume(runtime.conn, volume_id))
        content.delete_volume(runtime.conn, volume_id)
        changed(item.book_id, "volume", item.id)
        return Response(status_code=204)

    @router.get("/books/{book_id}/chapters")
    async def chapters(
        book_id: str, volume_id: str | None = None, view: views.View = "summary"
    ) -> list[views.ChapterDetail] | list[views.ChapterSummary]:
        required(content.get_book(runtime.conn, book_id))
        items = content.list_chapters(runtime.conn, book_id, volume_id=volume_id)
        documents = [views.ChapterDetail.read(item) for item in items]
        if view == "full":
            return documents
        return [
            views.ChapterSummary.model_validate(item, from_attributes=True) for item in documents
        ]

    @router.post("/books/{book_id}/chapters", status_code=201)
    async def add_chapter(book_id: str, body: ChapterInput) -> views.ChapterDetail:
        required(content.get_book(runtime.conn, book_id))
        check_volume(book_id, body.volume_id)
        with ensure_transaction(runtime.conn):
            item = content.create_chapter(
                runtime.conn,
                book_id=book_id,
                title=body.title,
                content=body.content,
                summary=body.summary,
                volume_id=body.volume_id,
                sort_order=body.supplied_order,
            )
            revision(item)
        changed(book_id, "chapter", item.id)
        return views.ChapterDetail.read(item)

    @router.get("/chapters/{chapter_id}")
    async def chapter(chapter_id: str) -> views.ChapterDetail:
        return views.ChapterDetail.read(required(content.get_chapter(runtime.conn, chapter_id)))

    @router.post("/chapters/{chapter_id}/move", status_code=204)
    async def move_chapter(chapter_id: str, body: ChapterMoveInput) -> Response:
        with ensure_transaction(runtime.conn, immediate=True):
            chapter = required(content.get_chapter(runtime.conn, chapter_id))
            body.check_revision(chapter)
            check_volume(chapter.book_id, body.volume_id)
            try:
                moved = content.move_chapter(runtime.conn, chapter, body.volume_id, body.before_id)
            except ValueError as exc:
                raise HTTPException(409, "Chapter is no longer in the target volume") from exc
        if moved:
            changed(chapter.book_id, "chapter", chapter_id)
        return Response(status_code=204)

    @router.put("/chapters/{chapter_id}/document", response_model=views.ChapterDetail)
    async def save_chapter_document(
        chapter_id: str, body: DocumentSaveInput
    ) -> views.ChapterDetail | views.EntryDetail:
        return save_document(TargetType.CHAPTER, chapter_id, body)

    @router.patch("/chapters/{chapter_id}")
    async def edit_chapter(chapter_id: str, body: ChapterPatch) -> views.ChapterDetail:
        with ensure_transaction(runtime.conn, immediate=True):
            existing = required(content.get_chapter(runtime.conn, chapter_id))
            body.check_revision(existing)
            if "volume_id" in body.model_fields_set:
                check_volume(existing.book_id, body.volume_id)
            item = content.update_chapter(
                runtime.conn,
                chapter_id,
                title=supplied(body, "title", body.title),
                content=supplied(body, "content", body.content),
                summary=supplied(body, "summary", body.summary),
                volume_id=supplied(body, "volume_id", body.volume_id),
                sort_order=body.supplied_order,
            )
            changes.record_chapter_edit(runtime.conn, existing, item)
            changes.resolve_document_suggestion(runtime.conn, item)
        if item != existing:
            changed(item.book_id, "chapter", item.id)
        return views.ChapterDetail.read(item)

    @router.delete("/chapters/{chapter_id}", status_code=204)
    async def remove_chapter(chapter_id: str, empty_only: bool = False) -> Response:
        return remove_document(TargetType.CHAPTER, chapter_id, empty_only)

    def remove_document(kind: TargetType, target_id: str, empty_only: bool) -> Response:
        with ensure_transaction(runtime.conn, immediate=True):
            item = required(
                content.get_chapter(runtime.conn, target_id)
                if kind == TargetType.CHAPTER
                else content.get_entry(runtime.conn, target_id)
            )
            if not changes.delete_document(runtime.conn, item, empty_only=empty_only):
                raise HTTPException(409, "文档有内容、历史记录或建议，请确认移入回收站。")
        changed(item.book_id, "trash", item.id)
        return Response(status_code=204)

    @router.get("/books/{book_id}/entries")
    async def entries(
        book_id: str,
        kind: EntryKind | None = None,
        visibility: EntryVisibility | None = None,
        view: views.View = "summary",
    ) -> list[views.EntryDetail] | list[views.EntrySummary]:
        required(content.get_book(runtime.conn, book_id))
        items = content.list_entries(runtime.conn, book_id, kind=kind, visibility=visibility)
        documents = [views.EntryDetail.read(item) for item in items]
        if view == "full":
            return documents
        return [views.EntrySummary.model_validate(item, from_attributes=True) for item in documents]

    @router.post("/books/{book_id}/entries", status_code=201)
    async def add_entry(book_id: str, body: EntryInput) -> views.EntryDetail:
        required(content.get_book(runtime.conn, book_id))
        with ensure_transaction(runtime.conn):
            item = content.create_entry(
                runtime.conn,
                book_id=book_id,
                title=body.title,
                kind=body.kind,
                category=body.category,
                content=body.content,
                visibility=body.visibility,
                meta_json=body.meta_json,
                sort_order=body.supplied_order,
            )
            revision(item)
        changed(book_id, "entry", item.id)
        return views.EntryDetail.read(item)

    @router.get("/entries/{entry_id}")
    async def entry(entry_id: str) -> views.EntryDetail:
        return views.EntryDetail.read(required(content.get_entry(runtime.conn, entry_id)))

    @router.put("/entries/{entry_id}/document", response_model=views.EntryDetail)
    async def save_entry_document(
        entry_id: str, body: DocumentSaveInput
    ) -> views.ChapterDetail | views.EntryDetail:
        return save_document(TargetType.ENTRY, entry_id, body)

    @router.patch("/entries/{entry_id}")
    async def edit_entry(entry_id: str, body: EntryPatch) -> views.EntryDetail:
        with ensure_transaction(runtime.conn, immediate=True):
            body.check_revision(required(content.get_entry(runtime.conn, entry_id)))
            item = content.update_entry(
                runtime.conn,
                entry_id,
                title=supplied(body, "title", body.title),
                kind=supplied(body, "kind", body.kind),
                category=supplied(body, "category", body.category),
                content=supplied(body, "content", body.content),
                visibility=supplied(body, "visibility", body.visibility),
                meta_json=supplied(body, "meta_json", body.meta_json),
                sort_order=body.supplied_order,
            )
            revision(item)
            changes.resolve_document_suggestion(runtime.conn, item)
        changed(item.book_id, "entry", item.id)
        return views.EntryDetail.read(item)

    @router.delete("/entries/{entry_id}", status_code=204)
    async def remove_entry(entry_id: str, empty_only: bool = False) -> Response:
        return remove_document(TargetType.ENTRY, entry_id, empty_only)

    @router.get("/books/{book_id}/folders")
    async def entry_folders(
        book_id: str, kind: EntryKind | None = None
    ) -> list[views.FolderDetail]:
        required(content.get_book(runtime.conn, book_id))
        return [
            views.FolderDetail.read(item)
            for item in content.list_entry_folders(runtime.conn, book_id, kind=kind)
        ]

    @router.post("/books/{book_id}/folders", status_code=201)
    async def add_entry_folder(book_id: str, body: EntryFolderInput) -> views.FolderDetail:
        required(content.get_book(runtime.conn, book_id))
        if not body.title.strip():
            raise HTTPException(422, "Folder title cannot be blank")
        try:
            item = content.create_entry_folder(
                runtime.conn,
                book_id=book_id,
                kind=body.kind,
                title=body.title,
                description=body.description,
                sort_order=body.supplied_order,
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(409, "Folder with this name already exists") from exc
        changed(book_id, "folder", item.id)
        return views.FolderDetail.read(item)

    @router.patch("/folders/{folder_id}")
    async def edit_entry_folder(folder_id: str, body: FolderPatch) -> views.FolderDetail:
        if "title" in body.model_fields_set and not body.title.strip():
            raise HTTPException(422, "Folder title cannot be blank")
        try:
            with ensure_transaction(runtime.conn, immediate=True):
                body.check_revision(required(content.get_entry_folder(runtime.conn, folder_id)))
                item = content.update_entry_folder(
                    runtime.conn,
                    folder_id,
                    title=supplied(body, "title", body.title),
                    description=supplied(body, "description", body.description),
                    sort_order=body.supplied_order,
                )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(409, "Folder with this name already exists") from exc
        changed(item.book_id, "folder", item.id)
        return views.FolderDetail.read(item)

    @router.delete("/folders/{folder_id}", status_code=204)
    async def remove_entry_folder(folder_id: str) -> Response:
        existing = required(content.get_entry_folder(runtime.conn, folder_id))
        content.delete_entry_folder(runtime.conn, folder_id)
        changed(existing.book_id, "folder", folder_id)
        return Response(status_code=204)

    @router.head("/books/{book_id}/trash")
    async def trash_count(book_id: str) -> Response:
        required(content.get_book(runtime.conn, book_id))
        count = changes.count_trash(runtime.conn, book_id)
        return Response(headers={"X-Trash-Count": str(count)})

    @router.get("/books/{book_id}/trash")
    async def trash(book_id: str) -> TrashPayload:
        required(content.get_book(runtime.conn, book_id))
        return TrashPayload(
            chapters=content.list_deleted_chapters(runtime.conn, book_id),
            entries=content.list_deleted_entries(runtime.conn, book_id),
            rejected_changes=changes.list_pending_changes(
                runtime.conn, book_id, status=PendingStatus.REJECTED
            ),
        )

    @router.post("/books/{book_id}/trash/restore")
    async def restore_from_trash(
        book_id: str, body: TrashRestoreInput
    ) -> Chapter | Entry | PendingChange:
        required(content.get_book(runtime.conn, book_id))
        if body.target_type == "suggestion":
            with review_errors(), ensure_transaction(runtime.conn, immediate=True):
                proposal = required(changes.get_pending_change(runtime.conn, body.target_id))
                if proposal.book_id != book_id:
                    raise HTTPException(404, "Suggestion not found")
                reopened = changes.reopen_pending_change(
                    runtime.conn, body.target_id, expected_revision=body.expected_revision
                )
            publish_pending(runtime, reopened)
            return reopened
        with ensure_transaction(runtime.conn, immediate=True):
            if body.target_type == TargetType.CHAPTER:
                existing = required(
                    content.get_chapter(runtime.conn, body.target_id, include_deleted=True)
                )
                if existing.book_id != book_id or existing.deleted_at is None:
                    raise HTTPException(404, "Deleted chapter not found")
                restored: Chapter | Entry = content.restore_chapter(runtime.conn, body.target_id)
            else:
                existing_entry = required(
                    content.get_entry(runtime.conn, body.target_id, include_deleted=True)
                )
                if existing_entry.book_id != book_id or existing_entry.deleted_at is None:
                    raise HTTPException(404, "Deleted entry not found")
                restored = content.restore_entry(runtime.conn, body.target_id)
            changes.resolve_document_suggestion(runtime.conn, restored)
        changed(book_id, "trash", body.target_id)
        return restored

    @router.delete("/books/{book_id}/trash/{target_type}/{target_id}", status_code=204)
    async def purge_trash_item(book_id: str, target_type: TrashKind, target_id: str) -> Response:
        required(content.get_book(runtime.conn, book_id))
        with ensure_transaction(runtime.conn, immediate=True):
            if target_type == "suggestion":
                if not changes.purge_rejected_changes(runtime.conn, book_id, change_id=target_id):
                    raise HTTPException(404, "Rejected suggestion not found")
            elif target_type == TargetType.CHAPTER:
                existing = required(
                    content.get_chapter(runtime.conn, target_id, include_deleted=True)
                )
                if existing.book_id != book_id or existing.deleted_at is None:
                    raise HTTPException(404, "Deleted chapter not found")
                content.delete_chapter(runtime.conn, target_id, permanent=True)
            else:
                existing_entry = required(
                    content.get_entry(runtime.conn, target_id, include_deleted=True)
                )
                if existing_entry.book_id != book_id or existing_entry.deleted_at is None:
                    raise HTTPException(404, "Deleted entry not found")
                content.delete_entry(runtime.conn, target_id, permanent=True)
        changed(book_id, "trash", target_id)
        return Response(status_code=204)

    @router.delete("/books/{book_id}/trash", status_code=204)
    async def purge_trash(book_id: str) -> Response:
        required(content.get_book(runtime.conn, book_id))
        with ensure_transaction(runtime.conn, immediate=True):
            content.empty_trash(runtime.conn, book_id)
            changes.purge_rejected_changes(runtime.conn, book_id)
        changed(book_id, "trash", book_id)
        return Response(status_code=204)

    @router.get("/books/{book_id}/search")
    async def search(
        book_id: str,
        q: str,
        limit: int = Query(default=20, ge=1, le=200),
        offset: int = Query(default=0, ge=0),
    ) -> SearchPage:
        required(content.get_book(runtime.conn, book_id))
        return content.search_book_content_page(
            runtime.conn, book_id, q, limit=limit, offset=offset
        )

    @router.get("/books/{book_id}/pending-changes")
    async def pending(
        book_id: str, status: PendingStatus | None = None, view: views.View = "summary"
    ) -> list[PendingChange] | list[views.ProposalSummary]:
        required(content.get_book(runtime.conn, book_id))
        items = changes.list_pending_changes(runtime.conn, book_id, status=status)
        if view == "full":
            return [changes.with_preview(runtime.conn, item) for item in items]
        return [views.ProposalSummary.model_validate(item, from_attributes=True) for item in items]

    @router.get("/pending-changes/{change_id}")
    async def pending_change(change_id: str) -> PendingChange:
        item = required(changes.get_pending_change(runtime.conn, change_id, include_paused=False))
        return changes.with_preview(runtime.conn, item)

    def batch_changes(book_id: str, body: BatchChangesInput, *, apply: bool) -> BatchChangesResult:
        required(content.get_book(runtime.conn, book_id))
        ids = body.change_ids
        if ids is None:
            ids = [
                item.id
                for item in reversed(
                    changes.list_pending_changes(
                        runtime.conn, book_id, status=PendingStatus.PENDING
                    )
                )
            ]
        if len(ids) != len(set(ids)):
            raise HTTPException(422, "Duplicate pending change IDs")
        updated: list[PendingChange] = []
        with ensure_transaction(runtime.conn, immediate=True):
            for change_id in ids:
                try:
                    pending = required(changes.get_pending_change(runtime.conn, change_id))
                    if pending.book_id != book_id:
                        raise HTTPException(409, "Pending change belongs to another book")
                    if apply:
                        updated.append(changes.apply_pending_change(runtime.conn, change_id))
                    else:
                        updated.append(changes.reject_pending_change(runtime.conn, change_id))
                except (HTTPException, LookupError, ValueError) as exc:
                    raise HTTPException(
                        409,
                        detail={
                            "code": "batch_conflict",
                            "change_id": change_id,
                            "atomic": True,
                            "message": f"整批未执行。{exc.detail if isinstance(exc, HTTPException) else str(exc)}",
                        },
                    ) from exc
        for item in updated:
            publish_pending(runtime, item)
        return BatchChangesResult(changes=updated, count=len(updated))

    @router.post("/books/{book_id}/pending-changes/apply")
    async def apply_batch(book_id: str, body: BatchChangesInput) -> BatchChangesResult:
        return batch_changes(book_id, body, apply=True)

    @router.post("/books/{book_id}/pending-changes/reject")
    async def reject_batch(book_id: str, body: BatchChangesInput) -> BatchChangesResult:
        return batch_changes(book_id, body, apply=False)

    @contextmanager
    def review_errors() -> Iterator[None]:
        try:
            yield
        except changes.PendingExists:
            raise
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

    @router.post("/pending-changes/{change_id}/apply")
    async def apply(change_id: str, body: PendingApplyInput) -> PendingChange:
        with review_errors():
            item = changes.apply_pending_change(
                runtime.conn,
                change_id,
                expected_revision=body.expected_revision,
                expected_document_revision=body.expected_document_revision,
                content=body.content,
                confirm_conflict=body.confirm_conflict,
            )
        publish_pending(runtime, item)
        return item

    @router.post("/pending-changes/{change_id}/reject")
    async def reject(change_id: str, body: PendingResolveInput | None = None) -> PendingChange:
        with review_errors():
            item = changes.reject_pending_change(
                runtime.conn, change_id, expected_revision=body.expected_revision if body else None
            )
        publish_pending(runtime, item)
        return item

    @router.post("/pending-changes/{change_id}/reopen")
    async def reopen(change_id: str, body: PendingResolveInput | None = None) -> PendingChange:
        with review_errors():
            item = changes.reopen_pending_change(
                runtime.conn, change_id, expected_revision=body.expected_revision if body else None
            )
        publish_pending(runtime, item)
        return item

    @router.get("/books/{book_id}/revisions")
    async def revisions(
        book_id: str,
        target_type: TargetType | None = None,
        target_id: str | None = None,
        view: views.View = "summary",
    ) -> list[Revision] | list[views.RevisionSummary]:
        required(content.get_book(runtime.conn, book_id))
        items = changes.list_revisions(
            runtime.conn, book_id, target_type=target_type, target_id=target_id
        )
        if view == "full":
            return items
        return [views.RevisionSummary.model_validate(item, from_attributes=True) for item in items]

    @router.get("/revisions/{revision_id}")
    async def get_revision(revision_id: str) -> Revision:
        return required(changes.get_revision(runtime.conn, revision_id))

    def restore(target_type: TargetType, target_id: str, body: RestoreInput) -> RestoreResult:
        original = required(changes.get_revision(runtime.conn, body.revision_id))
        required(content.get_book(runtime.conn, original.book_id))
        with review_errors():
            item, saved, from_trash = changes.restore_revision(
                runtime.conn, body.revision_id, target_type=target_type, target_id=target_id
            )
        changed(item.book_id, "trash" if from_trash else target_type.value, item.id)
        return RestoreResult(target=item, revision=saved)

    @router.post("/chapters/{chapter_id}/restore")
    async def restore_chapter(chapter_id: str, body: RestoreInput) -> RestoreResult:
        return restore(TargetType.CHAPTER, chapter_id, body)

    @router.post("/entries/{entry_id}/restore")
    async def restore_entry(entry_id: str, body: RestoreInput) -> RestoreResult:
        return restore(TargetType.ENTRY, entry_id, body)

    return router
