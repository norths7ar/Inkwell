"""Visibility, draft revisions and optimistic concurrency for pending proposals."""

import json
import sqlite3

from pydantic import BaseModel, JsonValue, TypeAdapter

from backend.agent.proposals import (
    ENTRY_CREATION_FIELDS,
    ChapterEdit,
    EntryEdit,
    get_target,
)
from backend.storage.merge import merge_lines
from backend.storage.migrations import ensure_transaction
from backend.storage.models import (
    Entry,
    EntryVisibility,
    PendingAction,
    PendingChange,
    PendingStatus,
    TargetType,
    Visibility,
)
from backend.storage.repos.changes import (
    FieldValue,
    document_fields,
    document_revision_token,
    get_pending_change,
    resolve_included,
)

_PREVIOUS_DRAFT = "_previous_draft"
_FIELDS = TypeAdapter(dict[str, FieldValue])
_PAYLOAD = TypeAdapter(dict[str, JsonValue])


class Draft(BaseModel):
    title: str
    before_content: str
    after_content: str
    baseline: dict[str, FieldValue] | None
    fields: dict[str, FieldValue]

    def visible(self, scope: Visibility) -> bool:
        return _fields_visible(self.baseline or {}, scope) and _fields_visible(self.fields, scope)


class _VisibilityPayload(BaseModel):
    visibility: EntryVisibility | None = None
    baseline: dict[str, FieldValue] | None = None


def _fields_visible(fields: dict[str, FieldValue], scope: Visibility) -> bool:
    value = fields.get("visibility")
    return value is None or scope.allows(EntryVisibility(value))


def visible(
    conn: sqlite3.Connection,
    change: PendingChange,
    book_id: str,
    scope: Visibility,
    *,
    allow_private_creation: bool = False,
) -> bool:
    if change.book_id != book_id:
        return False
    if change.target_id is not None:
        target = get_target(conn, book_id, change.target_type, change.target_id)
        if target is None or (isinstance(target, Entry) and not scope.allows(target.visibility)):
            return False
    if change.target_type == TargetType.CHAPTER:
        return True
    if (
        allow_private_creation
        and change.action == PendingAction.CREATE
        and change.target_id is None
    ):
        return True
    payload = _VisibilityPayload.model_validate_json(change.payload_json)
    return (payload.visibility is None or scope.allows(payload.visibility)) and (
        _fields_visible(payload.baseline or {}, scope)
    )


def previous_draft(change: PendingChange, scope: Visibility) -> Draft | None:
    """Only disclose the saved draft if both its baseline and proposed visibility allow it."""
    saved = _PAYLOAD.validate_json(change.payload_json).get(_PREVIOUS_DRAFT)
    if saved is None:
        return None
    draft = Draft.model_validate(saved)
    return draft if draft.visible(scope) else None


def _current_draft(change: PendingChange, payload: dict[str, JsonValue]) -> Draft:
    fields: dict[str, FieldValue] = {}
    if change.action == PendingAction.CREATE:
        attributes = (
            ENTRY_CREATION_FIELDS if change.target_type == TargetType.ENTRY else {"volume_id"}
        )
        fields = _FIELDS.validate_python({k: payload[k] for k in attributes if k in payload})
    baseline = payload.get("baseline")
    return Draft(
        title=change.title,
        before_content=change.before_content,
        after_content=change.after_content,
        baseline=_FIELDS.validate_python(baseline) if baseline is not None else None,
        fields=fields,
    )


def _rebase(
    draft: Draft,
    current_content: str,
    baseline: dict[str, FieldValue],
    title: str,
    args: EntryEdit | ChapterEdit,
) -> Draft:
    if (
        draft.baseline is not None
        and "title" not in args.supplied_fields
        and "title" not in args.revert_fields
    ):
        old_title = draft.baseline["title"]
        if old_title != draft.title:
            if title not in (old_title, draft.title):
                raise ValueError("Conflicting title; provide its final value or revert it")
            title = draft.title
    if "content" in args.supplied_fields or "content" in args.revert_fields:
        content = current_content
    else:
        merged = merge_lines(draft.before_content, current_content, draft.after_content)
        if merged is None:
            raise ValueError("Conflicting content; provide the full merged text or revert content")
        content = merged
    return Draft(
        title=title,
        before_content=current_content,
        after_content=content,
        baseline=baseline,
        fields={},
    )


def _edit_draft(args: EntryEdit | ChapterEdit, draft: Draft) -> Draft:
    if args.revert_fields and draft.baseline is None:
        raise ValueError("Reverting fields requires a proposal with a known baseline")
    if "title" in args.revert_fields and draft.baseline is not None:
        original_title = draft.baseline["title"]
        if isinstance(original_title, str):
            draft.title = original_title
    if "content" in args.revert_fields:
        draft.after_content = draft.before_content
    if "title" in args.supplied_fields:
        draft.title = args.title
    draft.after_content = args.edited_content(draft.after_content)
    return draft


def _revise_draft(
    conn: sqlite3.Connection,
    change: PendingChange,
    args: EntryEdit | ChapterEdit,
    action: PendingAction,
    scope: Visibility,
) -> tuple[Draft, JsonValue]:
    payload = _PAYLOAD.validate_json(change.payload_json)
    draft = _current_draft(change, payload)
    if args.expected_document_revision is None:
        return _edit_draft(args, draft), None
    if change.target_id is None or draft.baseline is None:
        raise ValueError("Only existing documents with a known baseline can be rebased")
    target = get_target(conn, change.book_id, change.target_type, change.target_id)
    if target is None:
        raise LookupError("Proposal target unavailable")
    if document_revision_token(target) != args.expected_document_revision:
        raise ValueError("Document changed; read the proposal again before rebasing")
    if args.restore_draft:
        saved = previous_draft(change, scope)
        if saved is None:
            raise ValueError("No previous draft is available to restore")
        # Keep the old draft's baseline so normal review still merges or flags subsequent edits.
        return saved, None
    baseline = document_fields(target)
    if action == PendingAction.DELETE:
        previous = (
            draft.model_dump(mode="json")
            if change.action == PendingAction.UPDATE
            else payload.get(_PREVIOUS_DRAFT)
        )
        return Draft(
            title=target.title,
            before_content=target.content,
            after_content="",
            baseline=baseline,
            fields={},
        ), previous
    if change.action == PendingAction.DELETE:
        draft = Draft(
            title=target.title,
            before_content=target.content,
            after_content=target.content,
            baseline=baseline,
            fields={},
        )
    else:
        draft = _rebase(draft, target.content, baseline, target.title, args)
    return _edit_draft(args, draft), None


def revise(
    conn: sqlite3.Connection,
    book_id: str,
    args: EntryEdit | ChapterEdit,
    *,
    scope: Visibility,
    allow_private_creation: bool = False,
) -> PendingChange:
    with ensure_transaction(conn, immediate=True):
        change = get_pending_change(conn, args.change_id or "")
        if (
            change is None
            or args.document_type != change.target_type
            or not visible(
                conn, change, book_id, scope, allow_private_creation=allow_private_creation
            )
        ):
            raise LookupError("Proposal not found in current visible book content")
        if change.status != PendingStatus.PENDING:
            raise ValueError("Only pending proposals may be revised")
        if change.revision_token != args.expected_revision:
            raise ValueError("Proposal changed; read it again before revising")
        action = args.action or change.action
        if change.action == PendingAction.CREATE and args.action is not None:
            raise ValueError("A new document has no existing target; reject the creation instead")
        if change.action == PendingAction.DELETE and args.action is None:
            raise ValueError("Specify delete to reconfirm or update to replace the deletion")
        if args.restore_draft and change.action != PendingAction.DELETE:
            raise ValueError("Only a deletion can be converted back to its previous draft")
        if action != change.action and args.expected_document_revision is None:
            raise ValueError("Switching action requires the current preview.document_revision")
        if (
            change.action == PendingAction.DELETE
            and action == PendingAction.UPDATE
            and (args.revert_fields or not (args.restore_draft or args.supplied_fields))
        ):
            raise ValueError("Provide a new draft or restore the previous one")
        draft, previous = _revise_draft(conn, change, args, action, scope)
        if change.action == PendingAction.CREATE:
            draft.fields.update(
                args.model_dump(mode="json", include=args.revisable_attributes, exclude_unset=True)
            )
        payload: dict[str, JsonValue] = {**draft.fields}
        if draft.baseline is not None:
            payload["baseline"] = dict(draft.baseline)
        if change.source is not None:
            payload["source"] = change.source
        if previous is not None:
            payload[_PREVIOUS_DRAFT] = previous
        conn.execute(
            """UPDATE pending_changes
               SET action=?, after_content=?, title=?, before_content=?, payload_json=?
               WHERE id=?""",
            (
                action.value,
                draft.after_content,
                draft.title,
                draft.before_content,
                json.dumps(payload, ensure_ascii=False),
                change.id,
            ),
        )
        updated = get_pending_change(conn, change.id)
        if updated is None:
            raise LookupError("Proposal no longer exists")
        return resolve_included(conn, updated)
