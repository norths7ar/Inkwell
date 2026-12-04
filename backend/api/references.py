"""Validate explicit references against the same book and visibility scope as tools."""

import sqlite3
from collections.abc import Iterable

from fastapi import HTTPException

from backend.agent.references import EntityReference, ReferenceSnapshot
from backend.storage.models import Entry, Session, TargetType, Visibility
from backend.storage.repos import content


def resolve_references(
    conn: sqlite3.Connection, session: Session, references: Iterable[EntityReference]
) -> tuple[ReferenceSnapshot, ...]:
    snapshots: list[ReferenceSnapshot] = []
    for reference in dict.fromkeys(references):
        target = (
            content.get_chapter(conn, reference.target_id)
            if reference.target_type == TargetType.CHAPTER
            else content.get_entry(conn, reference.target_id)
        )
        if target is None or target.book_id != session.book_id:
            raise HTTPException(404, "Reference not found in this book")
        if (
            isinstance(target, Entry)
            and session.visibility_scope == Visibility.LOCAL
            and target.visibility == Visibility.GLOBAL
        ):
            raise HTTPException(403, "Reference is outside session visibility scope")
        snapshots.append(
            ReferenceSnapshot(
                target_type=reference.target_type,
                target_id=target.id,
                title=target.title,
                selected_text=reference.selected_text,
                start_line=reference.start_line,
                end_line=reference.end_line,
            )
        )
    return tuple(snapshots)
