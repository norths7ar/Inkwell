"""Repositories for pending changes and lightweight content revisions."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from dataclasses import replace
from datetime import datetime, timedelta

from pydantic import BaseModel, JsonValue, TypeAdapter

from backend.storage.ids import new_id, utc_now
from backend.storage.migrations import ensure_transaction
from backend.storage.models import (
    NEW_CHAPTER_TITLE,
    NEW_ENTRY_TITLES,
    Chapter,
    Entry,
    EntryKind,
    EntryVisibility,
    PendingAction,
    PendingChange,
    PendingChangeSummary,
    PendingFieldChange,
    PendingStatus,
    Revision,
    RevisionSource,
    TargetType,
    validate_entry_meta,
)
from backend.storage.repos.content import (
    UNSET,
    create_chapter,
    create_entry,
    delete_chapter,
    delete_entry,
    get_chapter,
    get_entry,
    get_volume,
    update_chapter,
    update_entry,
)

REJECTED_RETENTION_DAYS = 30
_SNAPSHOT_FIELDS = TypeAdapter(dict[str, JsonValue])
_AUTOSAVE_REVISION_INTERVAL = timedelta(minutes=5)
_FIELD_LABELS = {
    "title": "标题",
    "content": "正文",
    "volume_id": "所属分卷",
    "summary": "摘要",
    "sort_order": "排序",
    "kind": "资料类型",
    "category": "分类",
    "visibility": "可见范围",
    "meta_json": "附带属性",
}
type FieldValue = str | int | None


class _PendingPayload(BaseModel):
    baseline: dict[str, FieldValue] | None = None


def _document_fields(item: Chapter | Entry) -> dict[str, FieldValue]:
    fields: dict[str, FieldValue] = {"title": item.title}
    if isinstance(item, Chapter):
        fields.update(volume_id=item.volume_id, summary=item.summary, sort_order=item.sort_order)
    else:
        fields.update(
            kind=item.kind.value,
            category=item.category,
            visibility=item.visibility.value,
            meta_json=item.meta_json,
            sort_order=item.sort_order,
        )
    return fields


def document_revision_token(item: Chapter | Entry) -> str:
    data = json.dumps([item.id, _document_fields(item), item.content], ensure_ascii=False)
    return hashlib.sha256(data.encode()).hexdigest()


def _proposal_fields(change: PendingChange) -> dict[str, FieldValue]:
    payload = (
        _ChapterChangePayload.model_validate_json(change.payload_json)
        if change.target_type == TargetType.CHAPTER
        else _EntryChangePayload.model_validate_json(change.payload_json)
    )
    fields = TypeAdapter(dict[str, FieldValue]).validate_python(
        payload.model_dump(mode="json", exclude_unset=True)
    )
    # Null metadata means omitted, except volume_id which explicitly removes a chapter's volume.
    fields = {
        key: value for key, value in fields.items() if value is not None or key == "volume_id"
    }
    if change.title:
        fields = {"title": change.title, **fields}
    return fields


def _field_changes(change: PendingChange) -> list[PendingFieldChange]:
    baseline = _PendingPayload.model_validate_json(change.payload_json).baseline
    if change.action == PendingAction.DELETE:
        return []
    if change.action == PendingAction.CREATE:
        return [
            PendingFieldChange(key, None, value) for key, value in _proposal_fields(change).items()
        ]
    if baseline is None:
        return []
    return [
        PendingFieldChange(key, baseline[key], value)
        for key, value in _proposal_fields(change).items()
        if key in baseline and baseline[key] != value
    ]


def _check_expected_revision(change: PendingChange, expected: str | None) -> None:
    if expected is not None and expected != change.revision_token:
        raise ValueError("这项建议已更新，请重新查看后再操作。")


class DocumentConflict(ValueError):
    """The document no longer matches the editor's saved baseline."""


def content_snapshot(item: Chapter | Entry, *, deleted: bool = False) -> str:
    """Metadata accompanying an exact content revision, including ordering."""
    snapshot: dict[str, str | int | bool | None]
    if isinstance(item, Chapter):
        snapshot = {
            "volume_id": item.volume_id,
            "summary": item.summary,
            "sort_order": item.sort_order,
        }
    else:
        snapshot = {
            "kind": item.kind.value,
            "category": item.category,
            "visibility": item.visibility.value,
            "meta_json": item.meta_json,
            "sort_order": item.sort_order,
        }
    if deleted:
        snapshot["deleted"] = True
    return json.dumps(snapshot)


def record_content_revision(
    conn: sqlite3.Connection,
    item: Chapter | Entry,
    *,
    source: RevisionSource = RevisionSource.USER,
    pending_change_id: str | None = None,
    deleted: bool = False,
) -> Revision:
    return create_revision(
        conn,
        book_id=item.book_id,
        target_type=TargetType.CHAPTER if isinstance(item, Chapter) else TargetType.ENTRY,
        target_id=item.id,
        source=source,
        pending_change_id=pending_change_id,
        title=item.title,
        content=item.content,
        snapshot_json=content_snapshot(item, deleted=deleted),
    )


def _is_empty_placeholder(conn: sqlite3.Connection, item: Chapter | Entry) -> bool:
    """Require both the current document and every saved version to be disposable."""
    if item.content.strip():
        return False
    if isinstance(item, Chapter):
        target_type = TargetType.CHAPTER
        default_title = NEW_CHAPTER_TITLE
        if item.summary.strip():
            return False
    else:
        target_type = TargetType.ENTRY
        default_title = NEW_ENTRY_TITLES[item.kind]
        if (
            item.category.strip()
            or item.visibility != EntryVisibility.LOCAL
            or item.meta_json != validate_entry_meta(item.kind, "{}")
        ):
            return False
    if item.title != default_title:
        return False

    rows = conn.execute(
        """
        SELECT title, content, snapshot_json FROM revisions
        WHERE book_id = ? AND target_type = ? AND target_id = ?
        """,
        (item.book_id, target_type.value, item.id),
    )
    # Organization alone (ordering or volume membership) carries no writing.
    defaults = _document_fields(item)
    for row in rows:
        if row["title"] != default_title or row["content"].strip():
            return False
        try:
            snapshot = _SNAPSHOT_FIELDS.validate_json(row["snapshot_json"])
        except ValueError:
            return False
        for key, value in snapshot.items():
            if key not in {"volume_id", "sort_order", "deleted"} and (
                key not in defaults or defaults[key] != value
            ):
                return False
    return True


def delete_document(
    conn: sqlite3.Connection,
    item: Chapter | Entry,
    *,
    empty_only: bool = False,
    pending_change_id: str | None = None,
) -> bool:
    """Discard unused placeholders, otherwise preserve the document for recovery."""
    with ensure_transaction(conn, immediate=True):
        permanent = _is_empty_placeholder(conn, item)
        if empty_only and not permanent:
            return False
        if permanent:
            target_type = TargetType.CHAPTER if isinstance(item, Chapter) else TargetType.ENTRY
            conn.execute(
                "DELETE FROM revisions WHERE book_id = ? AND target_type = ? AND target_id = ?",
                (item.book_id, target_type.value, item.id),
            )
        elif pending_change_id is None:
            record_content_revision(conn, item)
        else:
            record_content_revision(
                conn,
                item,
                source=RevisionSource.PENDING_APPLY,
                pending_change_id=pending_change_id,
                deleted=True,
            )
        delete = delete_chapter if isinstance(item, Chapter) else delete_entry
        return delete(conn, item.id, permanent=permanent)


def _matches_metadata(item: Chapter | Entry, snapshot_json: str) -> bool:
    """A chapter's position is useful context in a snapshot, not a new draft."""
    if isinstance(item, Entry):
        return snapshot_json == content_snapshot(item)
    snapshot = _SNAPSHOT_FIELDS.validate_json(snapshot_json)
    return not snapshot.get("deleted") and snapshot.get("summary", "") == item.summary


def save_document(
    conn: sqlite3.Connection,
    target_type: TargetType,
    target_id: str,
    *,
    title: str,
    content: str,
    base_title: str,
    base_content: str,
    manual: bool,
) -> tuple[Chapter | Entry, bool]:
    """Compare and save title/body atomically; report any change to the document or history."""
    with ensure_transaction(conn, immediate=True):
        item = (
            get_chapter(conn, target_id)
            if target_type == TargetType.CHAPTER
            else get_entry(conn, target_id)
        )
        if item is None:
            raise LookupError(f"Document not found: {target_id}")

        current = (item.title, item.content)
        document_changed = current != (title, content)
        if document_changed:
            if current != (base_title, base_content):
                raise DocumentConflict(target_id)
            item = (
                update_chapter(conn, target_id, title=title, content=content)
                if target_type == TargetType.CHAPTER
                else update_entry(conn, target_id, title=title, content=content)
            )
        elif not manual:
            return item, False

        source = RevisionSource.USER if manual else RevisionSource.AUTOSAVE
        # Revisions are append-only. Compare against the last write even if
        # the clock moved backwards or two saves share a timestamp.
        latest = conn.execute(
            """
            SELECT source, title, content, snapshot_json, created_at FROM revisions
            WHERE book_id = ? AND target_type = ? AND target_id = ? AND (? OR source = ?)
            ORDER BY rowid DESC LIMIT 1
            """,
            (item.book_id, target_type.value, target_id, manual, source.value),
        ).fetchone()
        if latest is not None:
            if manual:
                if (
                    not document_changed
                    and latest["source"] == RevisionSource.USER
                    and (latest["title"], latest["content"]) == (title, content)
                    and _matches_metadata(item, latest["snapshot_json"])
                ):
                    return item, False
            else:
                elapsed = datetime.fromisoformat(utc_now()) - datetime.fromisoformat(
                    latest["created_at"]
                )
                if elapsed < _AUTOSAVE_REVISION_INTERVAL:
                    return item, True

        record_content_revision(conn, item, source=source)
        return item, True


def _preserve_current_document(conn: sqlite3.Connection, item: Chapter | Entry) -> None:
    target_type = TargetType.CHAPTER if isinstance(item, Chapter) else TargetType.ENTRY
    snapshots = conn.execute(
        """
        SELECT snapshot_json FROM revisions
        WHERE book_id = ? AND target_type = ? AND target_id = ?
          AND title = ? AND content = ?
        """,
        (
            item.book_id,
            target_type.value,
            item.id,
            item.title,
            item.content,
        ),
    )
    if not any(_matches_metadata(item, row["snapshot_json"]) for row in snapshots):
        record_content_revision(conn, item, source=RevisionSource.CHECKPOINT)


class _ChapterChangePayload(BaseModel):
    volume_id: str | None = None
    summary: str | None = None
    sort_order: int | None = None


class _EntryChangePayload(BaseModel):
    kind: EntryKind | None = None
    category: str | None = None
    visibility: EntryVisibility | None = None
    meta_json: str | None = None
    sort_order: int | None = None


def _pending_change_from_row(row: sqlite3.Row) -> PendingChange:
    raw_session_id = row["session_id"]
    raw_run_id = row["run_id"]
    raw_target_id = row["target_id"]
    raw_resolved_at = row["resolved_at"]
    change = PendingChange(
        id=str(row["id"]),
        book_id=str(row["book_id"]),
        session_id=str(raw_session_id) if raw_session_id is not None else None,
        run_id=str(raw_run_id) if raw_run_id is not None else None,
        target_type=TargetType(str(row["target_type"])),
        target_id=str(raw_target_id) if raw_target_id is not None else None,
        action=PendingAction(str(row["action"])),
        title=str(row["title"]),
        before_content=str(row["before_content"]),
        after_content=str(row["after_content"]),
        payload_json=str(row["payload_json"]),
        status=PendingStatus(str(row["status"])),
        created_at=str(row["created_at"]),
        resolved_at=str(raw_resolved_at) if raw_resolved_at is not None else None,
        field_changes=[],
        baseline_available=(
            str(row["action"]) == PendingAction.CREATE
            or _PendingPayload.model_validate_json(str(row["payload_json"])).baseline is not None
        ),
        revision_token=hashlib.sha256(
            json.dumps(
                [
                    row["id"],
                    row["status"],
                    row["title"],
                    row["before_content"],
                    row["after_content"],
                    row["payload_json"],
                    row["target_type"],
                    row["target_id"],
                    row["action"],
                    row["resolved_at"],
                ]
            ).encode()
        ).hexdigest(),
    )
    return replace(change, field_changes=_field_changes(change))


def _revision_from_row(row: sqlite3.Row) -> Revision:
    raw_pending_id = row["pending_change_id"]
    return Revision(
        id=str(row["id"]),
        book_id=str(row["book_id"]),
        target_type=TargetType(str(row["target_type"])),
        target_id=str(row["target_id"]),
        source=RevisionSource(str(row["source"])),
        pending_change_id=str(raw_pending_id) if raw_pending_id is not None else None,
        title=str(row["title"]),
        content=str(row["content"]),
        snapshot_json=str(row["snapshot_json"]),
        created_at=str(row["created_at"]),
    )


def create_revision(
    conn: sqlite3.Connection,
    *,
    book_id: str,
    target_type: TargetType,
    target_id: str,
    source: RevisionSource,
    title: str,
    content: str,
    snapshot_json: str = "{}",
    pending_change_id: str | None = None,
    revision_id: str | None = None,
) -> Revision:
    now = utc_now()
    resolved_id = revision_id or new_id()
    with ensure_transaction(conn):
        conn.execute(
            """
            INSERT INTO revisions (
                id, book_id, target_type, target_id, source,
                pending_change_id, title, content, snapshot_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                resolved_id,
                book_id,
                target_type.value,
                target_id,
                source.value,
                pending_change_id,
                title,
                content,
                snapshot_json,
                now,
            ),
        )
    revision = get_revision(conn, resolved_id)
    if revision is None:
        raise RuntimeError(f"Failed to load newly created revision {resolved_id}")
    return revision


def get_revision(conn: sqlite3.Connection, revision_id: str) -> Revision | None:
    row = conn.execute("SELECT * FROM revisions WHERE id = ?", (revision_id,)).fetchone()
    return _revision_from_row(row) if row is not None else None


def list_revisions(
    conn: sqlite3.Connection,
    book_id: str,
    *,
    target_type: TargetType | None = None,
    target_id: str | None = None,
) -> list[Revision]:
    clauses = ["book_id = ?"]
    params: list[str] = [book_id]
    if target_type is not None:
        clauses.append("target_type = ?")
        params.append(target_type.value)
    if target_id is not None:
        clauses.append("target_id = ?")
        params.append(target_id)
    where_sql = " AND ".join(clauses)
    rows = conn.execute(
        f"SELECT * FROM revisions WHERE {where_sql} ORDER BY created_at DESC, id DESC",
        params,
    ).fetchall()
    return [_revision_from_row(row) for row in rows]


def create_pending_change(
    conn: sqlite3.Connection,
    *,
    book_id: str,
    target_type: TargetType,
    action: PendingAction,
    target_id: str | None = None,
    session_id: str | None = None,
    run_id: str | None = None,
    title: str = "",
    before_content: str = "",
    after_content: str = "",
    payload_json: str = "{}",
    change_id: str | None = None,
) -> PendingChange:
    now = utc_now()
    resolved_id = change_id or new_id()
    with ensure_transaction(conn):
        if action != PendingAction.CREATE:
            target = (
                get_chapter(conn, target_id or "")
                if target_type == TargetType.CHAPTER
                else get_entry(conn, target_id or "")
            )
            if target is None or target.book_id != book_id:
                raise LookupError("建议对应的文档不存在。")
            payload = TypeAdapter(dict[str, JsonValue]).validate_json(payload_json)
            payload["baseline"] = {key: value for key, value in _document_fields(target).items()}
            payload_json = json.dumps(payload, ensure_ascii=False)
        conn.execute(
            """
            INSERT INTO pending_changes (
                id, book_id, session_id, run_id, target_type, target_id,
                action, title, before_content, after_content, payload_json,
                status, created_at, resolved_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
            """,
            (
                resolved_id,
                book_id,
                session_id,
                run_id,
                target_type.value,
                target_id,
                action.value,
                title,
                before_content,
                after_content,
                payload_json,
                PendingStatus.PENDING.value,
                now,
            ),
        )
    change = get_pending_change(conn, resolved_id)
    if change is None:
        raise RuntimeError(f"Failed to load newly created pending change {resolved_id}")
    return change


def get_pending_change(conn: sqlite3.Connection, change_id: str) -> PendingChange | None:
    row = conn.execute("SELECT * FROM pending_changes WHERE id = ?", (change_id,)).fetchone()
    return _pending_change_from_row(row) if row is not None else None


def list_pending_changes(
    conn: sqlite3.Connection,
    book_id: str,
    *,
    status: PendingStatus | None = None,
) -> list[PendingChange]:
    if status is None:
        rows = conn.execute(
            "SELECT * FROM pending_changes WHERE book_id = ? ORDER BY created_at DESC, id DESC",
            (book_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT * FROM pending_changes
            WHERE book_id = ? AND status = ?
            ORDER BY created_at DESC, id DESC
            """,
            (book_id, status.value),
        ).fetchall()
    return [_pending_change_from_row(row) for row in rows]


def list_session_pending_summaries(
    conn: sqlite3.Connection, book_id: str, session_id: str
) -> list[PendingChangeSummary]:
    rows = conn.execute(
        """
        SELECT id, title, status, run_id FROM pending_changes
        WHERE book_id = ? AND session_id = ?
        ORDER BY created_at DESC, id DESC
        """,
        (book_id, session_id),
    ).fetchall()
    return [
        PendingChangeSummary(
            id=str(row["id"]),
            title=str(row["title"]),
            status=PendingStatus(str(row["status"])),
            run_id=str(row["run_id"]) if row["run_id"] is not None else None,
        )
        for row in rows
    ]


def reject_pending_change(
    conn: sqlite3.Connection, change_id: str, *, expected_revision: str | None = None
) -> PendingChange:
    with ensure_transaction(conn):
        existing = get_pending_change(conn, change_id)
        if existing is None:
            raise LookupError("这项建议不存在。")
        _check_expected_revision(existing, expected_revision)
        if existing.status != PendingStatus.PENDING:
            raise ValueError("这项建议已处理，请刷新列表。")
        conn.execute(
            "UPDATE pending_changes SET status = ?, resolved_at = ? WHERE id = ?",
            (PendingStatus.REJECTED.value, utc_now(), change_id),
        )
    updated = get_pending_change(conn, change_id)
    if updated is None:
        raise LookupError(f"Pending change not found after reject: {change_id}")
    return updated


def count_trash(conn: sqlite3.Connection, book_id: str) -> int:
    row = conn.execute(
        """
        SELECT (SELECT COUNT(*) FROM chapters WHERE book_id = :book AND deleted_at IS NOT NULL)
             + (SELECT COUNT(*) FROM entries WHERE book_id = :book AND deleted_at IS NOT NULL)
             + (SELECT COUNT(*) FROM pending_changes WHERE book_id = :book AND status = 'rejected')
        """,
        {"book": book_id},
    ).fetchone()
    return int(row[0])


def purge_rejected_changes(
    conn: sqlite3.Connection, book_id: str, *, change_id: str | None = None
) -> int:
    """Permanently delete one rejected suggestion or all of them in this book."""
    with ensure_transaction(conn):
        return conn.execute(
            """
            DELETE FROM pending_changes
            WHERE book_id = ? AND status = 'rejected' AND (? IS NULL OR id = ?)
            """,
            (book_id, change_id, change_id),
        ).rowcount


def purge_expired_rejections(conn: sqlite3.Connection) -> set[str]:
    """Expire suggestions from their latest rejection and report affected books."""
    cutoff = datetime.fromisoformat(utc_now()) - timedelta(days=REJECTED_RETENTION_DAYS)
    with ensure_transaction(conn):
        rows = conn.execute(
            """
            DELETE FROM pending_changes
            WHERE status = 'rejected' AND resolved_at <= ?
            RETURNING book_id
            """,
            (cutoff.isoformat(),),
        )
        return {str(row[0]) for row in rows}


def reopen_pending_change(
    conn: sqlite3.Connection, change_id: str, *, expected_revision: str | None = None
) -> PendingChange:
    """Return a rejected proposal to review without changing its original baseline."""
    with ensure_transaction(conn, immediate=True):
        existing = get_pending_change(conn, change_id)
        if existing is None:
            raise LookupError("这项建议不存在。")
        _check_expected_revision(existing, expected_revision)
        if existing.status != PendingStatus.REJECTED:
            raise ValueError("只有已拒绝的建议可以重新放回待审。")
        conn.execute(
            "UPDATE pending_changes SET status = ?, resolved_at = NULL WHERE id = ?",
            (PendingStatus.PENDING.value, change_id),
        )
    updated = get_pending_change(conn, change_id)
    if updated is None:
        raise LookupError("这项建议不存在。")
    return updated


def check_pending_change(conn: sqlite3.Connection, change: PendingChange) -> set[str]:
    """Validate precisely the fields an update changes, or the whole deleted document."""
    if change.action == PendingAction.CREATE:
        affected = set(_proposal_fields(change))
    else:
        target = (
            get_chapter(conn, change.target_id or "")
            if change.target_type == TargetType.CHAPTER
            else get_entry(conn, change.target_id or "")
        )
        if target is None or target.book_id != change.book_id:
            raise ValueError("建议对应的文档已删除或不存在，请先查看回收站。")
        baseline = _PendingPayload.model_validate_json(change.payload_json).baseline
        if baseline is None:
            raise ValueError("这项旧建议缺少完整的修改基线，请让 AI 重新提出建议；原建议仍保留。")
        affected = (
            set(baseline)
            if change.action == PendingAction.DELETE
            else {item.field for item in change.field_changes}
        )
        current = _document_fields(target)
        conflicts = [key for key in affected if current.get(key) != baseline[key]]
        if change.action == PendingAction.DELETE or change.before_content != change.after_content:
            affected.add("content")
            if target.content != change.before_content:
                conflicts.append("content")
        if conflicts:
            labels = "、".join(_FIELD_LABELS[key] for key in _FIELD_LABELS if key in conflicts)
            raise ValueError(
                f"《{target.title}》的{labels}已变化，不能覆盖当前修改。请查看当前文档后重新提出建议。"
            )
    if change.target_type == TargetType.CHAPTER and "volume_id" in affected:
        volume_id = _ChapterChangePayload.model_validate_json(change.payload_json).volume_id
        if volume_id is not None:
            volume = get_volume(conn, volume_id)
            if volume is None or volume.book_id != change.book_id:
                raise ValueError("建议指定的分卷已删除或不属于本书，请重新提出建议。")
    return affected


def record_chapter_edit(
    conn: sqlite3.Connection,
    previous: Chapter,
    current: Chapter,
    *,
    pending_change_id: str | None = None,
) -> None:
    if previous.manuscript == current.manuscript:
        return
    if pending_change_id is not None:
        _preserve_current_document(conn, previous)
    record_content_revision(
        conn,
        current,
        source=RevisionSource.PENDING_APPLY
        if pending_change_id is not None
        else RevisionSource.USER,
        pending_change_id=pending_change_id,
    )


def _apply_chapter_change(
    conn: sqlite3.Connection,
    change: PendingChange,
    affected: set[str],
) -> Chapter:
    payload = _ChapterChangePayload.model_validate_json(change.payload_json or "{}")
    if change.action == PendingAction.CREATE:
        return create_chapter(
            conn,
            book_id=change.book_id,
            volume_id=payload.volume_id,
            title=change.title or NEW_CHAPTER_TITLE,
            content=change.after_content,
            summary=payload.summary or "",
            sort_order=payload.sort_order if payload.sort_order is not None else 0,
        )

    if change.target_id is None:
        raise ValueError(f"Pending change {change.id} is missing target_id")
    existing = get_chapter(conn, change.target_id)
    if existing is None:
        raise LookupError(f"Target chapter not found: {change.target_id}")

    if change.action == PendingAction.UPDATE:
        updated = update_chapter(
            conn,
            existing.id,
            volume_id=payload.volume_id if "volume_id" in affected else UNSET,
            title=change.title if "title" in affected else UNSET,
            content=change.after_content if "content" in affected else UNSET,
            summary=payload.summary
            if "summary" in affected and payload.summary is not None
            else UNSET,
            sort_order=payload.sort_order
            if "sort_order" in affected and payload.sort_order is not None
            else UNSET,
        )
        record_chapter_edit(conn, existing, updated, pending_change_id=change.id)
        return updated
    return existing


def _apply_entry_change(
    conn: sqlite3.Connection,
    change: PendingChange,
    affected: set[str],
) -> Entry:
    payload = _EntryChangePayload.model_validate_json(change.payload_json or "{}")
    if change.action == PendingAction.CREATE:
        kind = payload.kind or EntryKind.NOTE
        return create_entry(
            conn,
            book_id=change.book_id,
            kind=kind,
            title=change.title or NEW_ENTRY_TITLES[kind],
            category=payload.category or "",
            content=change.after_content,
            visibility=payload.visibility or EntryVisibility.LOCAL,
            meta_json=payload.meta_json or "{}",
            sort_order=payload.sort_order if payload.sort_order is not None else 0,
        )

    if change.target_id is None:
        raise ValueError(f"Pending change {change.id} is missing target_id")
    existing = get_entry(conn, change.target_id)
    if existing is None:
        raise LookupError(f"Target entry not found: {change.target_id}")

    if change.action == PendingAction.UPDATE:
        _preserve_current_document(conn, existing)
        return update_entry(
            conn,
            existing.id,
            kind=payload.kind if "kind" in affected and payload.kind is not None else UNSET,
            title=change.title if "title" in affected else UNSET,
            category=payload.category
            if "category" in affected and payload.category is not None
            else UNSET,
            content=change.after_content if "content" in affected else UNSET,
            visibility=payload.visibility
            if "visibility" in affected and payload.visibility is not None
            else UNSET,
            meta_json=payload.meta_json
            if "meta_json" in affected and payload.meta_json is not None
            else UNSET,
            sort_order=payload.sort_order
            if "sort_order" in affected and payload.sort_order is not None
            else UNSET,
        )
    return existing


def apply_pending_change(
    conn: sqlite3.Connection, change_id: str, *, expected_revision: str | None = None
) -> PendingChange:
    """Atomically apply a pending change, sync FTS5, record a revision, and mark applied."""
    with ensure_transaction(conn, immediate=True):
        existing = get_pending_change(conn, change_id)
        if existing is None:
            raise LookupError("这项建议不存在。")
        _check_expected_revision(existing, expected_revision)
        if existing.status != PendingStatus.PENDING:
            raise ValueError("这项建议已处理，请刷新列表。")
        affected = check_pending_change(conn, existing)

        item = (
            _apply_chapter_change(conn, existing, affected)
            if existing.target_type == TargetType.CHAPTER
            else _apply_entry_change(conn, existing, affected)
        )
        if existing.action == PendingAction.DELETE:
            delete_document(conn, item, pending_change_id=existing.id)
        elif existing.action == PendingAction.CREATE or isinstance(item, Entry):
            record_content_revision(
                conn, item, source=RevisionSource.PENDING_APPLY, pending_change_id=existing.id
            )
        conn.execute(
            """
            UPDATE pending_changes
            SET status = ?, target_id = ?, resolved_at = ?
            WHERE id = ?
            """,
            (PendingStatus.APPLIED.value, item.id, utc_now(), change_id),
        )

    updated = get_pending_change(conn, change_id)
    if updated is None:
        raise LookupError(f"Pending change not found after apply: {change_id}")
    return updated


def restore_revision(
    conn: sqlite3.Connection,
    revision_id: str,
    *,
    target_type: TargetType,
    target_id: str,
) -> tuple[Chapter | Entry, Revision]:
    """Restore title and body while retaining today's organization and previous content."""
    with ensure_transaction(conn, immediate=True):
        revision = get_revision(conn, revision_id)
        if revision is None:
            raise LookupError("这个历史版本不存在。")
        if revision.target_type != target_type or revision.target_id != target_id:
            raise ValueError("这个历史版本属于其他文档。")
        existing = (
            get_chapter(conn, target_id, include_deleted=True)
            if target_type == TargetType.CHAPTER
            else get_entry(conn, target_id, include_deleted=True)
        )
        if existing is None:
            raise LookupError("文档已被永久删除，无法恢复历史版本。")
        if existing.book_id != revision.book_id:
            raise ValueError("这个历史版本属于其他作品。")
        _preserve_current_document(conn, existing)
        restored = (
            update_chapter(
                conn, target_id, title=revision.title, content=revision.content, deleted_at=None
            )
            if target_type == TargetType.CHAPTER
            else update_entry(
                conn, target_id, title=revision.title, content=revision.content, deleted_at=None
            )
        )
        return restored, record_content_revision(conn, restored, source=RevisionSource.RESTORE)
