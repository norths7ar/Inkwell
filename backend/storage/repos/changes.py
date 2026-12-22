"""Repositories for pending changes and lightweight content revisions."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from dataclasses import replace
from datetime import datetime, timedelta

from pydantic import BaseModel, JsonValue, TypeAdapter

from backend.storage.ids import new_id, utc_now
from backend.storage.merge import review_lines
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
    PendingPreview,
    PendingStatus,
    Revision,
    RevisionSource,
    TargetType,
    validate_entry_meta,
)
from backend.storage.repos.content import (
    LIVE_PROPOSAL_TARGET_SQL,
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

_VISIBLE_PROPOSAL_SQL = f"(status != 'pending' OR {LIVE_PROPOSAL_TARGET_SQL})"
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
    source: str | None = None
    baseline: dict[str, FieldValue] | None = None


def document_fields(item: Chapter | Entry) -> dict[str, FieldValue]:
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
    data = json.dumps([item.id, document_fields(item), item.content], ensure_ascii=False)
    return hashlib.sha256(data.encode()).hexdigest()


def _proposal_fields(change: PendingChange) -> dict[str, FieldValue]:
    if change.action != PendingAction.CREATE:
        return {"title": change.title} if change.title else {}
    payload = (
        _ChapterChangePayload.model_validate_json(change.payload_json)
        if change.target_type == TargetType.CHAPTER
        else _EntryChangePayload.model_validate_json(change.payload_json)
    )
    fields = TypeAdapter(dict[str, FieldValue]).validate_python(
        payload.model_dump(mode="json", exclude_unset=True)
    )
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
    defaults = document_fields(item)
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
        target_type = TargetType.CHAPTER if isinstance(item, Chapter) else TargetType.ENTRY
        permanent = (
            _is_empty_placeholder(conn, item)
            and _pending_for_document(conn, item.book_id, target_type, item.id) is None
        )
        if empty_only and not permanent:
            return False
        if permanent:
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
            resolve_document_suggestion(conn, item)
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


class _EntryChangePayload(BaseModel):
    kind: EntryKind | None = None
    category: str | None = None
    visibility: EntryVisibility = EntryVisibility.LOCAL


def _pending_change_from_row(row: sqlite3.Row) -> PendingChange:
    raw_session_id = row["session_id"]
    raw_run_id = row["run_id"]
    raw_target_id = row["target_id"]
    raw_resolved_at = row["resolved_at"]
    payload = _PendingPayload.model_validate_json(str(row["payload_json"]))
    change = PendingChange(
        source=payload.source,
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
            str(row["action"]) == PendingAction.CREATE or payload.baseline is not None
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


class PendingExists(ValueError):
    def __init__(self, change_id: str) -> None:
        self.change_id = change_id
        super().__init__("这份文档已有待处理的建议，请继续修订或先处理已有建议。")


def _pending_for_document(
    conn: sqlite3.Connection, book_id: str, target_type: TargetType, target_id: str | None
) -> str | None:
    if target_id is None:
        return None
    row = conn.execute(
        """SELECT id FROM pending_changes
           WHERE book_id=? AND target_type=? AND target_id=? AND status='pending'
           ORDER BY created_at, id LIMIT 1""",
        (book_id, target_type.value, target_id),
    ).fetchone()
    return str(row["id"]) if row is not None else None


def _check_available(
    conn: sqlite3.Connection, book_id: str, target_type: TargetType, target_id: str | None
) -> None:
    change_id = _pending_for_document(conn, book_id, target_type, target_id)
    if change_id is not None:
        raise PendingExists(change_id)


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
    with ensure_transaction(conn, immediate=True):
        _check_available(conn, book_id, target_type, target_id)
        if action != PendingAction.CREATE:
            target = (
                get_chapter(conn, target_id or "")
                if target_type == TargetType.CHAPTER
                else get_entry(conn, target_id or "")
            )
            if target is None or target.book_id != book_id:
                raise LookupError("建议对应的文档不存在。")
            payload = TypeAdapter(dict[str, JsonValue]).validate_json(payload_json)
            payload["baseline"] = {key: value for key, value in document_fields(target).items()}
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


def get_pending_change(
    conn: sqlite3.Connection, change_id: str, *, include_paused: bool = True
) -> PendingChange | None:
    where_sql = "id = ?" if include_paused else f"id = ? AND {_VISIBLE_PROPOSAL_SQL}"
    row = conn.execute(f"SELECT * FROM pending_changes WHERE {where_sql}", (change_id,)).fetchone()
    return _pending_change_from_row(row) if row is not None else None


def _proposal_target(conn: sqlite3.Connection, change: PendingChange) -> Chapter | Entry | None:
    if change.target_id is None:
        return None
    get_document = get_chapter if change.target_type == TargetType.CHAPTER else get_entry
    target = get_document(conn, change.target_id)
    return target if target is not None and target.book_id == change.book_id else None


def _require_live_proposal_target(conn: sqlite3.Connection, change: PendingChange) -> None:
    if change.action == PendingAction.CREATE and change.target_id is None:
        return
    if _proposal_target(conn, change) is None:
        raise ValueError("建议对应的文档已删除或不存在，请先查看回收站。")


def list_pending_changes(
    conn: sqlite3.Connection,
    book_id: str,
    *,
    status: PendingStatus | None = None,
) -> list[PendingChange]:
    clauses = ["book_id = ?", _VISIBLE_PROPOSAL_SQL]
    params = [book_id]
    if status is not None:
        clauses.append("status = ?")
        params.append(status.value)
    where_sql = " AND ".join(clauses)
    rows = conn.execute(
        f"SELECT * FROM pending_changes WHERE {where_sql} ORDER BY created_at DESC, id DESC",
        params,
    ).fetchall()
    return [_pending_change_from_row(row) for row in rows]


def list_session_pending_summaries(
    conn: sqlite3.Connection, book_id: str, session_id: str
) -> list[PendingChangeSummary]:
    rows = conn.execute(
        f"""
        SELECT id, title, status, run_id FROM pending_changes
        WHERE book_id = ? AND session_id = ? AND {_VISIBLE_PROPOSAL_SQL}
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
    with ensure_transaction(conn, immediate=True):
        existing = get_pending_change(conn, change_id)
        if existing is None:
            raise LookupError("这项建议不存在。")
        _check_expected_revision(existing, expected_revision)
        if existing.status != PendingStatus.PENDING:
            raise ValueError("这项建议已处理，请刷新列表。")
        _require_live_proposal_target(conn, existing)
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
            raise ValueError("只有已拒绝的建议可以重新放回审阅。")
        _require_live_proposal_target(conn, existing)
        _check_available(conn, existing.book_id, existing.target_type, existing.target_id)
        conn.execute(
            "UPDATE pending_changes SET status = ?, resolved_at = NULL WHERE id = ?",
            (PendingStatus.PENDING.value, change_id),
        )
        updated = get_pending_change(conn, change_id)
        if updated is None:
            raise LookupError("这项建议不存在。")
        return resolve_included(conn, updated)


def _preview(change: PendingChange, target: Chapter | Entry) -> PendingPreview:
    baseline = _PendingPayload.model_validate_json(change.payload_json).baseline
    current = document_fields(target)
    token = document_revision_token(target)

    def conflict(message: str) -> PendingPreview:
        return PendingPreview("conflict", target.content, target.title, None, None, token, message)

    if baseline is None:
        return conflict("无法核对这份建议的原稿，请重新提出建议。")
    deleting = change.action == PendingAction.DELETE
    proposed = {item.field: item.after for item in change.field_changes}
    conflicts = [
        key
        for key in (baseline if deleting else proposed)
        if current[key] != baseline[key] and (deleting or current[key] != proposed[key])
    ]
    title = change.title if "title" in proposed else target.title
    if deleting:
        merged = ""
        body_conflict = target.content != change.before_content
    else:
        merged, body_conflict = review_lines(
            change.before_content, target.content, change.after_content
        )
    if body_conflict:
        conflicts.append("content")
    if conflicts:
        labels = "、".join(_FIELD_LABELS[key] for key in _FIELD_LABELS if key in conflicts)
        if deleting:
            return conflict(
                f"《{target.title}》的{labels}已变化，删除已暂停。请核对当前稿后重新提出删除建议，或直接拒绝。"
            )
        return PendingPreview(
            "conflict",
            target.content,
            target.title,
            merged,
            title,
            token,
            f"《{target.title}》的{labels}已变化，请核对后确认。",
            conflicts,
        )
    if (
        not deleting
        and merged == target.content
        and all(current[key] == value for key, value in proposed.items())
    ):
        return PendingPreview(
            "included", target.content, target.title, merged, title, token, "当前稿已包含全部修改。"
        )
    if target.content != change.before_content or target.title != baseline["title"]:
        return PendingPreview(
            "merged",
            target.content,
            target.title,
            merged,
            title,
            token,
            "已在预览中保留当前稿的修改。",
        )
    return PendingPreview("clean", target.content, target.title, merged, title, token, "")


def with_preview(conn: sqlite3.Connection, change: PendingChange) -> PendingChange:
    if change.status != PendingStatus.PENDING or change.action == PendingAction.CREATE:
        return change
    target = _proposal_target(conn, change)
    if target is None:
        return change
    preview = _preview(change, target)
    if change.action == PendingAction.DELETE and preview.status != "conflict":
        preview = replace(
            preview,
            message=(
                "这是未使用的空白文档，确认后将永久删除。"
                if _is_empty_placeholder(conn, target)
                else "确认后将移入回收站"
            ),
        )
    return replace(change, preview=preview)


def resolve_included(conn: sqlite3.Connection, change: PendingChange) -> PendingChange:
    """Finish a redundant suggestion inside the transaction that made it redundant."""
    checked = with_preview(conn, change)
    if checked.preview is None or checked.preview.status != "included":
        return checked
    conn.execute(
        "UPDATE pending_changes SET status=?, resolved_at=? WHERE id=? AND status=?",
        (PendingStatus.APPLIED.value, utc_now(), change.id, PendingStatus.PENDING.value),
    )
    resolved = get_pending_change(conn, change.id)
    if resolved is None:
        raise LookupError("这项建议不存在。")
    return resolved


def resolve_document_suggestion(conn: sqlite3.Connection, item: Chapter | Entry) -> None:
    kind = TargetType.CHAPTER if isinstance(item, Chapter) else TargetType.ENTRY
    key = _pending_for_document(conn, item.book_id, kind, item.id)
    if key and (change := get_pending_change(conn, key)) is not None:
        resolve_included(conn, change)


def _affected_fields(conn: sqlite3.Connection, change: PendingChange) -> set[str]:
    if change.action == PendingAction.CREATE:
        affected = set(_proposal_fields(change))
    else:
        affected = {item.field for item in change.field_changes}
        if change.before_content != change.after_content:
            affected.add("content")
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
    if change.action == PendingAction.CREATE:
        payload = _ChapterChangePayload.model_validate_json(change.payload_json)
        return create_chapter(
            conn,
            book_id=change.book_id,
            volume_id=payload.volume_id,
            title=change.title or NEW_CHAPTER_TITLE,
            content=change.after_content,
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
            title=change.title if "title" in affected else UNSET,
            content=change.after_content if "content" in affected else UNSET,
        )
        record_chapter_edit(conn, existing, updated, pending_change_id=change.id)
        return updated
    return existing


def _apply_entry_change(
    conn: sqlite3.Connection,
    change: PendingChange,
    affected: set[str],
) -> Entry:
    if change.action == PendingAction.CREATE:
        payload = _EntryChangePayload.model_validate_json(change.payload_json)
        kind = payload.kind or EntryKind.NOTE
        return create_entry(
            conn,
            book_id=change.book_id,
            kind=kind,
            title=change.title or NEW_ENTRY_TITLES[kind],
            category=payload.category or "",
            visibility=payload.visibility,
            content=change.after_content,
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
            title=change.title if "title" in affected else UNSET,
            content=change.after_content if "content" in affected else UNSET,
        )
    return existing


def apply_pending_change(
    conn: sqlite3.Connection,
    change_id: str,
    *,
    expected_revision: str | None = None,
    expected_document_revision: str | None = None,
    content: str | None = None,
    confirm_conflict: bool = False,
) -> PendingChange:
    """Apply atomically. Only the batch API can omit the proposal review token."""
    with ensure_transaction(conn, immediate=True):
        existing = get_pending_change(conn, change_id)
        if existing is None:
            raise LookupError("这项建议不存在。")
        _check_expected_revision(existing, expected_revision)
        if existing.status != PendingStatus.PENDING:
            raise ValueError("这项建议已处理，请刷新列表。")
        if (content is not None or confirm_conflict) and expected_revision is None:
            raise ValueError("请核对当前建议后再采纳。")
        if content is not None and existing.action == PendingAction.DELETE:
            raise ValueError("删除建议不能改写正文。")
        preview = with_preview(conn, existing).preview
        if existing.action == PendingAction.CREATE:
            _require_live_proposal_target(conn, existing)
        else:
            if preview is None:
                raise ValueError("建议对应的文档已删除或不存在，请先查看回收站。")
            if expected_revision is not None and expected_document_revision is None:
                raise ValueError("请先审阅当前稿的最新预览再确认。")
            if preview.status == "conflict" and (
                not confirm_conflict or preview.merged_content is None
            ):
                raise ValueError(preview.message)
            if existing.action == PendingAction.DELETE and (
                expected_revision is None or expected_document_revision is None
            ):
                raise ValueError("请单独审阅最新稿件并确认删除。")
            if (
                expected_document_revision is not None
                and preview.document_revision != expected_document_revision
            ):
                raise ValueError("当前稿在审阅期间已更新，请刷新建议后再确认。")
            if (
                preview.status == "merged"
                and preview.current_content != existing.before_content
                and existing.before_content != existing.after_content
                and (expected_document_revision is None or expected_revision is None)
            ):
                raise ValueError("当前稿已变化，请先查看合并后的建议再确认。")
            if preview.merged_content is not None:
                existing = replace(
                    existing,
                    before_content=preview.current_content,
                    after_content=preview.merged_content,
                )

        if content is not None:
            existing = replace(existing, after_content=content)
        if (
            preview
            and existing.action == PendingAction.UPDATE
            and preview.status != "included"
            and existing.after_content == preview.current_content
            and preview.merged_title == preview.current_title
        ):
            raise ValueError("拟稿与当前稿相同，请拒绝建议或继续修改。")
        target_id = existing.target_id
        delete_target: Chapter | Entry | None = None
        if preview is None or preview.status != "included":
            affected = _affected_fields(conn, existing)
            item = (
                _apply_chapter_change(conn, existing, affected)
                if existing.target_type == TargetType.CHAPTER
                else _apply_entry_change(conn, existing, affected)
            )
            if existing.action == PendingAction.DELETE:
                delete_target = item
            elif existing.action == PendingAction.CREATE or isinstance(item, Entry):
                record_content_revision(
                    conn, item, source=RevisionSource.PENDING_APPLY, pending_change_id=existing.id
                )
            target_id = item.id
        conn.execute(
            """
            UPDATE pending_changes
            SET status = ?, target_id = ?, resolved_at = ?, payload_json = ?, after_content = ?
            WHERE id = ?
            """,
            (
                PendingStatus.APPLIED.value,
                target_id,
                utc_now(),
                existing.public_payload(),
                existing.after_content,
                change_id,
            ),
        )
        if delete_target is not None:
            delete_document(conn, delete_target, pending_change_id=existing.id)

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
) -> tuple[Chapter | Entry, Revision, bool]:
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
        if (
            existing.deleted_at is None
            and existing.title == revision.title
            and existing.content == revision.content
        ):
            return existing, revision, False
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
        resolve_document_suggestion(conn, restored)
        saved = record_content_revision(conn, restored, source=RevisionSource.RESTORE)
        return restored, saved, existing.deleted_at is not None
