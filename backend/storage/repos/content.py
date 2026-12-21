"""Repositories for books, volumes, chapters, entries, and full-text search."""

from __future__ import annotations

import re
import sqlite3
from bisect import bisect_left
from collections.abc import Iterable
from contextlib import closing
from dataclasses import dataclass, replace
from enum import Enum

from backend.storage.ids import new_id, utc_now
from backend.storage.migrations import ensure_transaction
from backend.storage.models import (
    Book,
    Chapter,
    Entry,
    EntryFolder,
    EntryKind,
    EntryVisibility,
    SearchHit,
    SearchOccurrence,
    SearchPage,
    SearchRange,
    SearchResult,
    TargetType,
    Visibility,
    Volume,
    validate_entry_meta,
)


class Unset(Enum):
    """Sentinel distinguishing omitted update fields from explicit None values."""

    VALUE = "unset"


UNSET = Unset.VALUE


# A targetless creation or an existing, non-trashed document can be reviewed.
LIVE_PROPOSAL_TARGET_SQL = """
    ((pending_changes.action = 'create' AND pending_changes.target_id IS NULL)
     OR (pending_changes.target_type = 'chapter' AND EXISTS (
         SELECT 1 FROM chapters
         WHERE id = pending_changes.target_id AND book_id = pending_changes.book_id
           AND deleted_at IS NULL
     ))
     OR (pending_changes.target_type = 'entry' AND EXISTS (
         SELECT 1 FROM entries
         WHERE id = pending_changes.target_id AND book_id = pending_changes.book_id
           AND deleted_at IS NULL
     )))
"""


def count_words(text: str) -> int:
    """Count non-whitespace characters for consistent CJK/Latin length tracking."""
    return sum(1 for char in text if not char.isspace())


def upsert_fts(
    conn: sqlite3.Connection,
    *,
    target_type: TargetType,
    target_id: str,
    book_id: str,
    title: str,
    body: str,
) -> None:
    """Replace the FTS5 index row for a single chapter or entry."""
    delete_fts(conn, target_type=target_type, target_id=target_id)
    conn.execute(
        """
        INSERT INTO content_fts (target_type, target_id, book_id, title, body)
        VALUES (?, ?, ?, ?, ?)
        """,
        (target_type.value, target_id, book_id, title, body),
    )


def delete_fts(conn: sqlite3.Connection, *, target_type: TargetType, target_id: str) -> None:
    conn.execute(
        "DELETE FROM content_fts WHERE target_type = ? AND target_id = ?",
        (target_type.value, target_id),
    )


def delete_book_fts(conn: sqlite3.Connection, *, book_id: str) -> None:
    conn.execute("DELETE FROM content_fts WHERE book_id = ?", (book_id,))


def _book_from_row(row: sqlite3.Row) -> Book:
    keys = set(row.keys())
    return Book(
        id=str(row["id"]),
        title=str(row["title"]),
        description=str(row["description"]),
        rules_markdown=str(row["rules_markdown"]),
        default_visibility=Visibility(str(row["default_visibility"])),
        created_at=str(row["created_at"]),
        updated_at=str(row["updated_at"]),
        cover_path=str(row["cover_path"]),
        chapter_count=int(row["chapter_count"]) if "chapter_count" in keys else 0,
        word_count=int(row["word_count"]) if "word_count" in keys else 0,
    )


def _volume_from_row(row: sqlite3.Row) -> Volume:
    return Volume(
        id=str(row["id"]),
        book_id=str(row["book_id"]),
        title=str(row["title"]),
        description=str(row["description"]),
        sort_order=int(row["sort_order"]),
        created_at=str(row["created_at"]),
        updated_at=str(row["updated_at"]),
    )


def _chapter_from_row(row: sqlite3.Row) -> Chapter:
    keys = set(row.keys())
    raw_volume_id = row["volume_id"]
    raw_deleted_at = row["deleted_at"] if "deleted_at" in keys else None
    return Chapter(
        id=str(row["id"]),
        book_id=str(row["book_id"]),
        volume_id=str(raw_volume_id) if raw_volume_id is not None else None,
        title=str(row["title"]),
        content=str(row["content"]),
        summary=str(row["summary"]),
        word_count=int(row["word_count"]),
        sort_order=int(row["sort_order"]),
        created_at=str(row["created_at"]),
        updated_at=str(row["updated_at"]),
        deleted_at=str(raw_deleted_at) if raw_deleted_at is not None else None,
    )


def _entry_from_row(row: sqlite3.Row) -> Entry:
    keys = set(row.keys())
    raw_deleted_at = row["deleted_at"] if "deleted_at" in keys else None
    return Entry(
        id=str(row["id"]),
        book_id=str(row["book_id"]),
        kind=EntryKind(str(row["kind"])),
        title=str(row["title"]),
        category=str(row["category"]),
        content=str(row["content"]),
        visibility=EntryVisibility(str(row["visibility"])),
        meta_json=str(row["meta_json"]),
        sort_order=int(row["sort_order"]),
        created_at=str(row["created_at"]),
        updated_at=str(row["updated_at"]),
        deleted_at=str(raw_deleted_at) if raw_deleted_at is not None else None,
    )


def _entry_folder_from_row(row: sqlite3.Row) -> EntryFolder:
    return EntryFolder(
        id=str(row["id"]),
        book_id=str(row["book_id"]),
        kind=EntryKind(str(row["kind"])),
        title=str(row["title"]),
        description=str(row["description"]),
        sort_order=int(row["sort_order"]),
        created_at=str(row["created_at"]),
        updated_at=str(row["updated_at"]),
    )


def _ensure_entry_folder(
    conn: sqlite3.Connection, *, book_id: str, kind: EntryKind, title: str
) -> None:
    if (
        title
        and not conn.execute(
            "SELECT 1 FROM entry_folders WHERE book_id = ? AND kind = ? AND title = ?",
            (book_id, kind.value, title),
        ).fetchone()
    ):
        create_entry_folder(conn, book_id=book_id, kind=kind, title=title)


def create_book(
    conn: sqlite3.Connection,
    *,
    title: str,
    description: str = "",
    rules_markdown: str = "",
    default_visibility: Visibility = Visibility.LOCAL,
    cover_path: str = "",
    book_id: str | None = None,
) -> Book:
    now = utc_now()
    resolved_id = book_id or new_id()
    with ensure_transaction(conn):
        conn.execute(
            """
            INSERT INTO books (
                id, title, description, rules_markdown, default_visibility, cover_path,
                created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                resolved_id,
                title,
                description,
                rules_markdown,
                default_visibility.value,
                cover_path,
                now,
                now,
            ),
        )
    book = get_book(conn, resolved_id)
    if book is None:
        raise RuntimeError(f"Failed to load newly created book {resolved_id}")
    return book


def get_book(conn: sqlite3.Connection, book_id: str) -> Book | None:
    row = conn.execute(
        """
        SELECT
            b.*,
            COUNT(c.id) AS chapter_count,
            COALESCE(SUM(c.word_count), 0) AS word_count
        FROM books b
        LEFT JOIN chapters c ON c.book_id = b.id AND c.deleted_at IS NULL
        WHERE b.id = ?
        GROUP BY b.id
        """,
        (book_id,),
    ).fetchone()
    return _book_from_row(row) if row is not None else None


def list_books(conn: sqlite3.Connection) -> list[Book]:
    rows = conn.execute(
        """
        SELECT
            b.*,
            COUNT(c.id) AS chapter_count,
            COALESCE(SUM(c.word_count), 0) AS word_count
        FROM books b
        LEFT JOIN chapters c ON c.book_id = b.id AND c.deleted_at IS NULL
        GROUP BY b.id
        ORDER BY b.updated_at DESC, b.id ASC
        """
    ).fetchall()
    return [_book_from_row(row) for row in rows]


@dataclass(frozen=True, slots=True)
class ShelfDocument:
    id: str
    kind: str
    title: str
    updated_at: str


@dataclass(frozen=True, slots=True)
class ShelfSession:
    id: str
    title: str


@dataclass(frozen=True, slots=True)
class BookActivity:
    document: ShelfDocument | None
    session: ShelfSession | None
    pending: int


def book_activity(conn: sqlite3.Connection, book_id: str) -> BookActivity:
    """Return shelf links without loading manuscripts, conversation bodies or diffs."""
    doc = conn.execute(
        """
        SELECT id, 'chapter' AS kind, title, updated_at FROM chapters
        WHERE book_id = ? AND deleted_at IS NULL
        UNION ALL
        SELECT id, kind, title, updated_at FROM entries
        WHERE book_id = ? AND deleted_at IS NULL
        ORDER BY updated_at DESC, id DESC LIMIT 1
        """,
        (book_id, book_id),
    ).fetchone()
    session = conn.execute(
        "SELECT id, title FROM sessions WHERE book_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1",
        (book_id,),
    ).fetchone()
    pending = conn.execute(
        f"""
        SELECT COUNT(*) FROM pending_changes
        WHERE book_id = ? AND status = 'pending' AND {LIVE_PROPOSAL_TARGET_SQL}
        """,
        (book_id,),
    ).fetchone()[0]
    return BookActivity(
        ShelfDocument(*doc) if doc else None, ShelfSession(*session) if session else None, pending
    )


def update_book(
    conn: sqlite3.Connection,
    book_id: str,
    *,
    title: str | Unset = UNSET,
    description: str | Unset = UNSET,
    rules_markdown: str | Unset = UNSET,
    default_visibility: Visibility | Unset = UNSET,
    cover_path: str | Unset = UNSET,
) -> Book:
    existing = get_book(conn, book_id)
    if existing is None:
        raise LookupError(f"Book not found: {book_id}")
    now = utc_now()
    with ensure_transaction(conn):
        conn.execute(
            """
            UPDATE books
            SET title = ?, description = ?, rules_markdown = ?, default_visibility = ?,
                cover_path = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                existing.title if isinstance(title, Unset) else title,
                existing.description if isinstance(description, Unset) else description,
                existing.rules_markdown if isinstance(rules_markdown, Unset) else rules_markdown,
                (
                    existing.default_visibility
                    if isinstance(default_visibility, Unset)
                    else default_visibility
                ).value,
                existing.cover_path if isinstance(cover_path, Unset) else cover_path,
                now,
                book_id,
            ),
        )
    updated = get_book(conn, book_id)
    if updated is None:
        raise LookupError(f"Book not found after update: {book_id}")
    return updated


def delete_book(conn: sqlite3.Connection, book_id: str) -> bool:
    with ensure_transaction(conn):
        delete_book_fts(conn, book_id=book_id)
        cursor = conn.execute("DELETE FROM books WHERE id = ?", (book_id,))
    return cursor.rowcount > 0


def create_volume(
    conn: sqlite3.Connection,
    *,
    book_id: str,
    title: str,
    description: str = "",
    sort_order: int | Unset = UNSET,
    volume_id: str | None = None,
) -> Volume:
    now = utc_now()
    resolved_id = volume_id or new_id()
    with ensure_transaction(conn, immediate=True):
        if isinstance(sort_order, Unset):
            sort_order = conn.execute(
                "SELECT COALESCE(MAX(sort_order) + 1, 0) FROM volumes WHERE book_id = ?",
                (book_id,),
            ).fetchone()[0]
        conn.execute(
            """
            INSERT INTO volumes (id, book_id, title, description, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (resolved_id, book_id, title, description, sort_order, now, now),
        )
    volume = get_volume(conn, resolved_id)
    if volume is None:
        raise RuntimeError(f"Failed to load newly created volume {resolved_id}")
    return volume


def get_volume(conn: sqlite3.Connection, volume_id: str) -> Volume | None:
    row = conn.execute("SELECT * FROM volumes WHERE id = ?", (volume_id,)).fetchone()
    return _volume_from_row(row) if row is not None else None


def list_volumes(conn: sqlite3.Connection, book_id: str) -> list[Volume]:
    rows = conn.execute(
        "SELECT * FROM volumes WHERE book_id = ? ORDER BY sort_order ASC, created_at ASC",
        (book_id,),
    ).fetchall()
    return [_volume_from_row(row) for row in rows]


def update_volume(
    conn: sqlite3.Connection,
    volume_id: str,
    *,
    title: str | Unset = UNSET,
    description: str | Unset = UNSET,
    sort_order: int | Unset = UNSET,
) -> Volume:
    existing = get_volume(conn, volume_id)
    if existing is None:
        raise LookupError(f"Volume not found: {volume_id}")
    now = utc_now()
    with ensure_transaction(conn):
        conn.execute(
            """
            UPDATE volumes
            SET title = ?, description = ?, sort_order = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                existing.title if isinstance(title, Unset) else title,
                existing.description if isinstance(description, Unset) else description,
                existing.sort_order if isinstance(sort_order, Unset) else sort_order,
                now,
                volume_id,
            ),
        )
    updated = get_volume(conn, volume_id)
    if updated is None:
        raise LookupError(f"Volume not found after update: {volume_id}")
    return updated


def delete_volume(conn: sqlite3.Connection, volume_id: str) -> bool:
    with ensure_transaction(conn):
        cursor = conn.execute("DELETE FROM volumes WHERE id = ?", (volume_id,))
    return cursor.rowcount > 0


def _new_document_order(first: int | None, last: int | None, *, grouped: bool) -> int:
    if first is None or last is None:
        return 0
    return last + 1 if grouped else first - 1


def create_chapter(
    conn: sqlite3.Connection,
    *,
    book_id: str,
    title: str,
    content: str = "",
    summary: str = "",
    volume_id: str | None = None,
    sort_order: int | Unset = UNSET,
    chapter_id: str | None = None,
) -> Chapter:
    now = utc_now()
    resolved_id = chapter_id or new_id()
    words = count_words(content)
    with ensure_transaction(conn, immediate=True):
        if isinstance(sort_order, Unset):
            first, last = conn.execute(
                """
                SELECT MIN(sort_order), MAX(sort_order)
                FROM chapters WHERE book_id = ? AND volume_id IS ? AND deleted_at IS NULL
                """,
                (book_id, volume_id),
            ).fetchone()
            sort_order = _new_document_order(first, last, grouped=volume_id is not None)
        conn.execute(
            """
            INSERT INTO chapters (
                id, book_id, volume_id, title, content, summary,
                word_count, sort_order, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (resolved_id, book_id, volume_id, title, content, summary, words, sort_order, now, now),
        )
        upsert_fts(
            conn,
            target_type=TargetType.CHAPTER,
            target_id=resolved_id,
            book_id=book_id,
            title=title,
            body=content,
        )
    chapter = get_chapter(conn, resolved_id)
    if chapter is None:
        raise RuntimeError(f"Failed to load newly created chapter {resolved_id}")
    return chapter


def get_chapter(
    conn: sqlite3.Connection, chapter_id: str, *, include_deleted: bool = False
) -> Chapter | None:
    sql = (
        "SELECT * FROM chapters WHERE id = ?"
        if include_deleted
        else "SELECT * FROM chapters WHERE id = ? AND deleted_at IS NULL"
    )
    row = conn.execute(sql, (chapter_id,)).fetchone()
    return _chapter_from_row(row) if row is not None else None


def list_chapters(
    conn: sqlite3.Connection,
    book_id: str,
    *,
    volume_id: str | None = None,
    include_deleted: bool = False,
) -> list[Chapter]:
    clauses = ["book_id = ?"]
    params: list[str] = [book_id]
    if not include_deleted:
        clauses.append("deleted_at IS NULL")
    if volume_id is not None:
        clauses.append("volume_id = ?")
        params.append(volume_id)
    where_sql = " AND ".join(clauses)
    rows = conn.execute(
        f"SELECT * FROM chapters WHERE {where_sql} ORDER BY sort_order ASC, created_at ASC",
        params,
    ).fetchall()
    return [_chapter_from_row(row) for row in rows]


def list_deleted_chapters(conn: sqlite3.Connection, book_id: str) -> list[Chapter]:
    rows = conn.execute(
        """
        SELECT * FROM chapters
        WHERE book_id = ? AND deleted_at IS NOT NULL
        ORDER BY deleted_at DESC, created_at DESC
        """,
        (book_id,),
    ).fetchall()
    return [_chapter_from_row(row) for row in rows]


def _set_chapter_positions(
    conn: sqlite3.Connection, volume_id: str | None, positions: Iterable[tuple[str, int]]
) -> None:
    """Directory changes do not touch manuscript timestamps or the search index."""
    conn.executemany(
        "UPDATE chapters SET volume_id = ?, sort_order = ? WHERE id = ?",
        ((volume_id, order, chapter_id) for chapter_id, order in positions),
    )


def move_chapter(
    conn: sqlite3.Connection, chapter: Chapter, volume_id: str | None, before_id: str | None
) -> bool:
    """Move within the caller's transaction without editing the manuscript."""
    same_volume = chapter.volume_id == volume_id
    if before_id is None:
        if same_volume:
            return False
        _set_chapter_positions(conn, volume_id, [(chapter.id, chapter.sort_order)])
        return True

    rows = conn.execute(
        """
        SELECT id, sort_order FROM chapters
        WHERE book_id = ? AND volume_id IS ? AND deleted_at IS NULL
        ORDER BY sort_order, created_at
        """,
        (chapter.book_id, volume_id),
    )
    orders = {row["id"]: row["sort_order"] for row in rows}
    ids = list(orders)
    if same_volume:
        if before_id == chapter.id:
            return False
        ids.remove(chapter.id)
    index = ids.index(before_id)
    ids.insert(index, chapter.id)
    if ids == list(orders):
        return False

    # Reuse existing positions, resolving ties and making room for a new chapter.
    positions = list(orders.values())
    if not same_volume:
        positions.insert(index, positions[index])
    for i in range(1, len(positions)):
        positions[i] = max(positions[i], positions[i - 1] + 1)
    _set_chapter_positions(
        conn,
        volume_id,
        (
            (item_id, position)
            for item_id, position in zip(ids, positions, strict=True)
            if orders.get(item_id) != position
        ),
    )
    return True


def update_chapter(
    conn: sqlite3.Connection,
    chapter_id: str,
    *,
    volume_id: str | None | Unset = UNSET,
    title: str | Unset = UNSET,
    content: str | Unset = UNSET,
    summary: str | Unset = UNSET,
    sort_order: int | Unset = UNSET,
    deleted_at: str | None | Unset = UNSET,
) -> Chapter:
    existing = get_chapter(conn, chapter_id, include_deleted=True)
    if existing is None:
        raise LookupError(f"Chapter not found: {chapter_id}")
    new_title = existing.title if isinstance(title, Unset) else title
    new_content = existing.content if isinstance(content, Unset) else content
    new_volume_id = existing.volume_id if isinstance(volume_id, Unset) else volume_id
    new_summary = existing.summary if isinstance(summary, Unset) else summary
    new_sort_order = existing.sort_order if isinstance(sort_order, Unset) else sort_order
    new_deleted_at = existing.deleted_at if isinstance(deleted_at, Unset) else deleted_at
    if (
        new_title,
        new_content,
        new_summary,
    ) == existing.manuscript and new_deleted_at == existing.deleted_at:
        if (new_volume_id, new_sort_order) == (existing.volume_id, existing.sort_order):
            return existing
        with ensure_transaction(conn):
            _set_chapter_positions(conn, new_volume_id, [(chapter_id, new_sort_order)])
        return replace(existing, volume_id=new_volume_id, sort_order=new_sort_order)
    words = count_words(new_content) if new_content != existing.content else existing.word_count
    now = utc_now()
    with ensure_transaction(conn):
        conn.execute(
            """
            UPDATE chapters
            SET volume_id = ?, title = ?, content = ?, summary = ?,
                word_count = ?, sort_order = ?, updated_at = ?, deleted_at = ?
            WHERE id = ?
            """,
            (
                new_volume_id,
                new_title,
                new_content,
                new_summary,
                words,
                new_sort_order,
                now,
                new_deleted_at,
                chapter_id,
            ),
        )
        if new_deleted_at is None:
            upsert_fts(
                conn,
                target_type=TargetType.CHAPTER,
                target_id=chapter_id,
                book_id=existing.book_id,
                title=new_title,
                body=new_content,
            )
        else:
            delete_fts(conn, target_type=TargetType.CHAPTER, target_id=chapter_id)
    updated = get_chapter(conn, chapter_id, include_deleted=True)
    if updated is None:
        raise LookupError(f"Chapter not found after update: {chapter_id}")
    return updated


def delete_chapter(conn: sqlite3.Connection, chapter_id: str, *, permanent: bool = False) -> bool:
    with ensure_transaction(conn):
        delete_fts(conn, target_type=TargetType.CHAPTER, target_id=chapter_id)
        if permanent:
            _purge_document_proposals(conn, TargetType.CHAPTER, chapter_id)
            cursor = conn.execute("DELETE FROM chapters WHERE id = ?", (chapter_id,))
        else:
            now = utc_now()
            cursor = conn.execute(
                """
                UPDATE chapters
                SET deleted_at = ?, updated_at = ?
                WHERE id = ? AND deleted_at IS NULL
                """,
                (now, now, chapter_id),
            )
    return cursor.rowcount > 0


def restore_chapter(conn: sqlite3.Connection, chapter_id: str) -> Chapter:
    existing = get_chapter(conn, chapter_id, include_deleted=True)
    if existing is None or existing.deleted_at is None:
        raise LookupError(f"Deleted chapter not found: {chapter_id}")
    target_volume_id = existing.volume_id
    if target_volume_id is not None and get_volume(conn, target_volume_id) is None:
        target_volume_id = None
    return update_chapter(conn, chapter_id, volume_id=target_volume_id, deleted_at=None)


def create_entry(
    conn: sqlite3.Connection,
    *,
    book_id: str,
    kind: EntryKind,
    title: str,
    category: str = "",
    content: str = "",
    visibility: EntryVisibility | Visibility = EntryVisibility.LOCAL,
    meta_json: str = "{}",
    sort_order: int | Unset = UNSET,
    entry_id: str | None = None,
) -> Entry:
    normalized_meta = validate_entry_meta(kind, meta_json)
    now = utc_now()
    resolved_id = entry_id or new_id()
    category = category.strip()
    with ensure_transaction(conn, immediate=True):
        if isinstance(sort_order, Unset):
            first, last = conn.execute(
                """
                SELECT MIN(sort_order), MAX(sort_order)
                FROM entries
                WHERE book_id = ? AND kind = ? AND category = ? AND deleted_at IS NULL
                """,
                (book_id, kind.value, category),
            ).fetchone()
            sort_order = _new_document_order(first, last, grouped=bool(category))
        conn.execute(
            """
            INSERT INTO entries (
                id, book_id, kind, title, category, content,
                visibility, meta_json, sort_order, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                resolved_id,
                book_id,
                kind.value,
                title,
                category,
                content,
                visibility.value,
                normalized_meta,
                sort_order,
                now,
                now,
            ),
        )
        _ensure_entry_folder(conn, book_id=book_id, kind=kind, title=category)
        upsert_fts(
            conn,
            target_type=TargetType.ENTRY,
            target_id=resolved_id,
            book_id=book_id,
            title=title,
            body=content,
        )
    entry = get_entry(conn, resolved_id)
    if entry is None:
        raise RuntimeError(f"Failed to load newly created entry {resolved_id}")
    return entry


def get_entry(
    conn: sqlite3.Connection, entry_id: str, *, include_deleted: bool = False
) -> Entry | None:
    sql = (
        "SELECT * FROM entries WHERE id = ?"
        if include_deleted
        else "SELECT * FROM entries WHERE id = ? AND deleted_at IS NULL"
    )
    row = conn.execute(sql, (entry_id,)).fetchone()
    return _entry_from_row(row) if row is not None else None


def list_entries(
    conn: sqlite3.Connection,
    book_id: str,
    *,
    kind: EntryKind | None = None,
    visibility: EntryVisibility | Visibility | None = None,
    include_deleted: bool = False,
) -> list[Entry]:
    clauses = ["book_id = ?"]
    params: list[str] = [book_id]
    if not include_deleted:
        clauses.append("deleted_at IS NULL")
    if kind is not None:
        clauses.append("kind = ?")
        params.append(kind.value)
    if visibility is not None:
        clauses.append("visibility = ?")
        params.append(visibility.value)
    where_sql = " AND ".join(clauses)
    rows = conn.execute(
        f"SELECT * FROM entries WHERE {where_sql} ORDER BY sort_order ASC, created_at ASC",
        params,
    ).fetchall()
    return [_entry_from_row(row) for row in rows]


def list_deleted_entries(conn: sqlite3.Connection, book_id: str) -> list[Entry]:
    rows = conn.execute(
        """
        SELECT * FROM entries
        WHERE book_id = ? AND deleted_at IS NOT NULL
        ORDER BY deleted_at DESC, created_at DESC
        """,
        (book_id,),
    ).fetchall()
    return [_entry_from_row(row) for row in rows]


def update_entry(
    conn: sqlite3.Connection,
    entry_id: str,
    *,
    kind: EntryKind | Unset = UNSET,
    title: str | Unset = UNSET,
    category: str | Unset = UNSET,
    content: str | Unset = UNSET,
    visibility: EntryVisibility | Visibility | Unset = UNSET,
    meta_json: str | Unset = UNSET,
    sort_order: int | Unset = UNSET,
    deleted_at: str | None | Unset = UNSET,
) -> Entry:
    existing = get_entry(conn, entry_id, include_deleted=True)
    if existing is None:
        raise LookupError(f"Entry not found: {entry_id}")
    new_kind = existing.kind if isinstance(kind, Unset) else kind
    new_title = existing.title if isinstance(title, Unset) else title
    new_category = existing.category if isinstance(category, Unset) else category.strip()
    new_content = existing.content if isinstance(content, Unset) else content
    new_visibility = existing.visibility if isinstance(visibility, Unset) else visibility
    raw_meta = existing.meta_json if isinstance(meta_json, Unset) else meta_json
    normalized_meta = validate_entry_meta(new_kind, raw_meta)
    new_sort_order = existing.sort_order if isinstance(sort_order, Unset) else sort_order
    new_deleted_at = existing.deleted_at if isinstance(deleted_at, Unset) else deleted_at
    now = utc_now()
    with ensure_transaction(conn):
        conn.execute(
            """
            UPDATE entries
            SET kind = ?, title = ?, category = ?, content = ?,
                visibility = ?, meta_json = ?, sort_order = ?, updated_at = ?, deleted_at = ?
            WHERE id = ?
            """,
            (
                new_kind.value,
                new_title,
                new_category,
                new_content,
                new_visibility.value,
                normalized_meta,
                new_sort_order,
                now,
                new_deleted_at,
                entry_id,
            ),
        )
        if new_deleted_at is None:
            _ensure_entry_folder(conn, book_id=existing.book_id, kind=new_kind, title=new_category)
            upsert_fts(
                conn,
                target_type=TargetType.ENTRY,
                target_id=entry_id,
                book_id=existing.book_id,
                title=new_title,
                body=new_content,
            )
        else:
            delete_fts(conn, target_type=TargetType.ENTRY, target_id=entry_id)
    updated = get_entry(conn, entry_id, include_deleted=True)
    if updated is None:
        raise LookupError(f"Entry not found after update: {entry_id}")
    return updated


def delete_entry(conn: sqlite3.Connection, entry_id: str, *, permanent: bool = False) -> bool:
    with ensure_transaction(conn):
        delete_fts(conn, target_type=TargetType.ENTRY, target_id=entry_id)
        if permanent:
            _purge_document_proposals(conn, TargetType.ENTRY, entry_id)
            cursor = conn.execute("DELETE FROM entries WHERE id = ?", (entry_id,))
        else:
            now = utc_now()
            cursor = conn.execute(
                """
                UPDATE entries
                SET deleted_at = ?, updated_at = ?
                WHERE id = ? AND deleted_at IS NULL
                """,
                (now, now, entry_id),
            )
    return cursor.rowcount > 0


def restore_entry(conn: sqlite3.Connection, entry_id: str) -> Entry:
    existing = get_entry(conn, entry_id, include_deleted=True)
    if existing is None or existing.deleted_at is None:
        raise LookupError(f"Deleted entry not found: {entry_id}")
    return update_entry(conn, entry_id, deleted_at=None)


def _purge_document_proposals(
    conn: sqlite3.Connection, target_type: TargetType, target_id: str
) -> None:
    table = "chapters" if target_type == TargetType.CHAPTER else "entries"
    conn.execute(
        f"""
        DELETE FROM pending_changes
        WHERE status = 'pending' AND target_type = ? AND target_id = ?
          AND book_id = (SELECT book_id FROM {table} WHERE id = ?)
        """,
        (target_type.value, target_id, target_id),
    )


def empty_trash(conn: sqlite3.Connection, book_id: str) -> int:
    with ensure_transaction(conn):
        conn.execute(
            """
            DELETE FROM pending_changes
            WHERE book_id = :book AND status = 'pending' AND (
                (target_type = 'chapter' AND target_id IN (
                    SELECT id FROM chapters WHERE book_id = :book AND deleted_at IS NOT NULL
                ))
                OR (target_type = 'entry' AND target_id IN (
                    SELECT id FROM entries WHERE book_id = :book AND deleted_at IS NOT NULL
                ))
            )
            """,
            {"book": book_id},
        )
        chapters_cursor = conn.execute(
            "DELETE FROM chapters WHERE book_id = ? AND deleted_at IS NOT NULL",
            (book_id,),
        )
        entries_cursor = conn.execute(
            "DELETE FROM entries WHERE book_id = ? AND deleted_at IS NOT NULL",
            (book_id,),
        )
    return chapters_cursor.rowcount + entries_cursor.rowcount


def list_entry_folders(
    conn: sqlite3.Connection, book_id: str, *, kind: EntryKind | None = None
) -> list[EntryFolder]:
    if kind is None:
        rows = conn.execute(
            """
            SELECT * FROM entry_folders
            WHERE book_id = ?
            ORDER BY sort_order ASC, created_at ASC
            """,
            (book_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT * FROM entry_folders
            WHERE book_id = ? AND kind = ?
            ORDER BY sort_order ASC, created_at ASC
            """,
            (book_id, kind.value),
        ).fetchall()
    return [_entry_folder_from_row(row) for row in rows]


def get_entry_folder(conn: sqlite3.Connection, folder_id: str) -> EntryFolder | None:
    row = conn.execute("SELECT * FROM entry_folders WHERE id = ?", (folder_id,)).fetchone()
    return _entry_folder_from_row(row) if row is not None else None


def create_entry_folder(
    conn: sqlite3.Connection,
    *,
    book_id: str,
    kind: EntryKind,
    title: str,
    description: str = "",
    sort_order: int | Unset = UNSET,
    folder_id: str | None = None,
) -> EntryFolder:
    now = utc_now()
    resolved_id = folder_id or new_id()
    clean_title = title.strip()
    with ensure_transaction(conn, immediate=True):
        if isinstance(sort_order, Unset):
            sort_order = conn.execute(
                """
                SELECT COALESCE(MAX(sort_order) + 1, 0) FROM entry_folders
                WHERE book_id = ? AND kind = ?
                """,
                (book_id, kind.value),
            ).fetchone()[0]
        conn.execute(
            """
            INSERT INTO entry_folders (
                id, book_id, kind, title, description, sort_order, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (resolved_id, book_id, kind.value, clean_title, description, sort_order, now, now),
        )
    folder = get_entry_folder(conn, resolved_id)
    if folder is None:
        raise RuntimeError(f"Failed to load newly created entry folder {resolved_id}")
    return folder


def update_entry_folder(
    conn: sqlite3.Connection,
    folder_id: str,
    *,
    title: str | Unset = UNSET,
    description: str | Unset = UNSET,
    sort_order: int | Unset = UNSET,
) -> EntryFolder:
    existing = get_entry_folder(conn, folder_id)
    if existing is None:
        raise LookupError(f"Entry folder not found: {folder_id}")
    new_title = existing.title if isinstance(title, Unset) else title.strip()
    new_description = existing.description if isinstance(description, Unset) else description
    new_sort_order = existing.sort_order if isinstance(sort_order, Unset) else sort_order
    now = utc_now()
    with ensure_transaction(conn):
        conn.execute(
            """
            UPDATE entry_folders
            SET title = ?, description = ?, sort_order = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_title, new_description, new_sort_order, now, folder_id),
        )
        if new_title != existing.title:
            conn.execute(
                """
                UPDATE entries
                SET category = ?, updated_at = ?
                WHERE book_id = ? AND kind = ? AND category = ?
                """,
                (new_title, now, existing.book_id, existing.kind.value, existing.title),
            )
    updated = get_entry_folder(conn, folder_id)
    if updated is None:
        raise LookupError(f"Entry folder not found after update: {folder_id}")
    return updated


def delete_entry_folder(conn: sqlite3.Connection, folder_id: str) -> bool:
    existing = get_entry_folder(conn, folder_id)
    if existing is None:
        return False
    now = utc_now()
    with ensure_transaction(conn):
        conn.execute(
            """
            UPDATE entries
            SET category = '', updated_at = ?
            WHERE book_id = ? AND kind = ? AND category = ?
            """,
            (now, existing.book_id, existing.kind.value, existing.title),
        )
        cursor = conn.execute("DELETE FROM entry_folders WHERE id = ?", (folder_id,))
    return cursor.rowcount > 0


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _make_snippet(title: str, body: str, term: str, radius: int = 24) -> str:
    idx = body.find(term)
    if idx < 0:
        return title if not body else body[: radius * 2]
    start = max(0, idx - radius)
    end = min(len(body), idx + len(term) + radius)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(body) else ""
    return f"{prefix}{body[start:end]}{suffix}"


def _search_rows(
    conn: sqlite3.Connection,
    book_id: str,
    term: str,
    *,
    limit: int = -1,
    structured: bool = False,
    entry_scope: Visibility | None = None,
) -> sqlite3.Cursor:
    entry_filter = ""
    entry_params: tuple[str, ...] = ()
    if entry_scope is not None:
        entry_filter = "AND visibility IN ('local', ?)"
        entry_params = (entry_scope.value,)
    if len(term) >= 3:
        fts_query = '"' + term.replace('"', '""') + '"'
        if structured:
            # Read the ranges' source text and its version from the same live document.
            projection = """
                COALESCE(chapters.title, entries.title) AS title,
                COALESCE(chapters.content, entries.content) AS body,
                COALESCE(chapters.updated_at, entries.updated_at) AS updated_at
            """
            source = """
                LEFT JOIN chapters ON content_fts.target_type = 'chapter'
                    AND chapters.id = content_fts.target_id
                    AND chapters.book_id = content_fts.book_id
                    AND chapters.deleted_at IS NULL
                LEFT JOIN entries ON content_fts.target_type = 'entry'
                    AND entries.id = content_fts.target_id
                    AND entries.book_id = content_fts.book_id
                    AND entries.deleted_at IS NULL
            """
            live_only = "AND (chapters.id IS NOT NULL OR entries.id IS NOT NULL)"
        else:
            projection = "title, snippet(content_fts, 4, '[', ']', '...', 12) AS snippet"
            source = live_only = ""
        entry_visibility = (
            f"""AND (content_fts.target_type = 'chapter' OR EXISTS (
                SELECT 1 FROM entries
                WHERE entries.id = content_fts.target_id
                  AND entries.book_id = content_fts.book_id
                  AND deleted_at IS NULL {entry_filter}
            ))"""
            if entry_scope is not None
            else ""
        )
        tie_breaker = ", target_type, target_id" if structured else ""
        return conn.execute(
            f"""
            SELECT target_type, target_id, content_fts.book_id, {projection}
            FROM content_fts {source}
            WHERE content_fts MATCH ? AND content_fts.book_id = ? {live_only}
                {entry_visibility}
            ORDER BY rank{tie_breaker}
            LIMIT ?
            """,
            (fts_query, book_id, *entry_params, limit),
        )

    like_pattern = f"%{_escape_like(term)}%"
    order = "ORDER BY target_type, target_id" if structured else ""
    return conn.execute(
        f"""
        SELECT 'chapter' AS target_type, id AS target_id, book_id, title, content AS body, updated_at
        FROM chapters
        WHERE book_id = ? AND deleted_at IS NULL
          AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
        UNION ALL
        SELECT 'entry' AS target_type, id AS target_id, book_id, title, content AS body, updated_at
        FROM entries
        WHERE book_id = ? AND deleted_at IS NULL {entry_filter}
          AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
        {order}
        LIMIT ?
        """,
        (
            book_id,
            like_pattern,
            like_pattern,
            book_id,
            *entry_params,
            like_pattern,
            like_pattern,
            limit,
        ),
    )


def search_book_content(
    conn: sqlite3.Connection,
    book_id: str,
    query: str,
    *,
    entry_scope: Visibility,
    limit: int = 20,
) -> list[SearchHit]:
    """Search chapters and entries using the AI tool's existing snippet format."""
    term = query.strip()
    if not term or limit <= 0:
        return []

    with closing(_search_rows(conn, book_id, term, limit=limit, entry_scope=entry_scope)) as rows:
        return [
            SearchHit(
                target_type=TargetType(str(row["target_type"])),
                target_id=str(row["target_id"]),
                book_id=str(row["book_id"]),
                title=str(row["title"]),
                snippet=(
                    str(row["snippet"] or row["title"])
                    if len(term) >= 3
                    else _make_snippet(str(row["title"]), str(row["body"]), term)
                ),
            )
            for row in rows
        ]


_ASTRAL = re.compile(r"[\U00010000-\U0010ffff]")
_SEARCH_CONTEXT = 24


def _normalize_line_breaks(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _utf16_index(index: int, astral_indices: list[int]) -> int:
    # Each preceding non-BMP character adds a second code unit.
    return index + bisect_left(astral_indices, index)


def _collect_title_matches(title: str, pattern: re.Pattern[str]) -> list[SearchRange]:
    astral_indices = [match.start() for match in _ASTRAL.finditer(title)]
    return [
        SearchRange(
            from_=_utf16_index(match.start(), astral_indices),
            to=_utf16_index(match.end(), astral_indices),
        )
        for match in pattern.finditer(title)
    ]


def _collect_occurrences(body: str, pattern: re.Pattern[str]) -> list[SearchOccurrence]:
    astral_indices = [match.start() for match in _ASTRAL.finditer(body)]
    occurrences: list[SearchOccurrence] = []
    for match in pattern.finditer(body):
        start, end = match.span()
        excerpt_start = max(0, start - _SEARCH_CONTEXT)
        excerpt_end = min(len(body), end + _SEARCH_CONTEXT)
        from_ = _utf16_index(start, astral_indices)
        to = _utf16_index(end, astral_indices)
        excerpt_origin = _utf16_index(excerpt_start, astral_indices)
        occurrences.append(
            SearchOccurrence(
                from_=from_,
                to=to,
                text=match[0],
                excerpt=body[excerpt_start:excerpt_end],
                excerpt_from=from_ - excerpt_origin,
                excerpt_to=to - excerpt_origin,
            )
        )
    return occurrences


def search_book_content_page(
    conn: sqlite3.Connection,
    book_id: str,
    query: str,
    *,
    limit: int = 20,
    offset: int = 0,
) -> SearchPage:
    """Find literal document matches with UTF-16 offsets for the editor."""
    term = query.strip()
    if not term or limit <= 0:
        return SearchPage(items=[], has_more=False, next_offset=None)

    # SQLite's short LIKE fallback only folds ASCII case.
    flags = re.IGNORECASE | (re.ASCII if len(term) < 3 else re.NOFLAG)
    pattern = re.compile(re.escape(_normalize_line_breaks(term)), flags)
    items: list[SearchResult] = []
    skipped = 0
    with closing(_search_rows(conn, book_id, term, structured=True)) as rows:
        for row in rows:
            title = _normalize_line_breaks(str(row["title"]))
            body = _normalize_line_breaks(str(row["body"]))
            if not pattern.search(title) and not pattern.search(body):
                continue
            if skipped < offset:
                skipped += 1
                continue
            if len(items) == limit:
                return SearchPage(items=items, has_more=True, next_offset=offset + limit)

            title_matches = _collect_title_matches(title, pattern)
            matches = _collect_occurrences(body, pattern)
            items.append(
                SearchResult(
                    target_type=TargetType(str(row["target_type"])),
                    target_id=str(row["target_id"]),
                    book_id=str(row["book_id"]),
                    title=title,
                    snippet=matches[0].excerpt if matches else body[: 2 * _SEARCH_CONTEXT] or title,
                    updated_at=str(row["updated_at"]),
                    title_matches=title_matches,
                    matches=matches,
                )
            )
    return SearchPage(items=items, has_more=False, next_offset=None)
