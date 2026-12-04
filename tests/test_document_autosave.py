"""Current document persistence and recoverable history through the writing API."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Barrier
from unittest.mock import patch

import httpx
import pytest

from backend.storage.db import Database
from backend.storage.models import PendingAction, RevisionSource, TargetType
from backend.storage.repos import changes
from tests.test_api import identifier, obj
from tests.test_m2_content import content_workspace, history


async def save(
    client: httpx.AsyncClient,
    resource: str,
    *,
    base: tuple[str, str],
    draft: tuple[str, str],
    mode: str = "auto",
) -> httpx.Response:
    return await client.put(
        f"{resource}/document",
        json={
            "base": {"title": base[0], "content": base[1]},
            "title": draft[0],
            "content": draft[1],
            "mode": mode,
        },
    )


@pytest.mark.parametrize("collection", ["chapters", "entries"])
def test_autosaves_update_current_document_without_rewriting_history(collection: str) -> None:
    async def scenario() -> None:
        async with content_workspace() as (client, _):
            book_id = identifier(await client.post("/api/books", json={"title": "Book"}))
            original = ("Original", "originalneedle")
            start = obj(
                await client.post(
                    f"/api/books/{book_id}/{collection}",
                    json={"title": original[0], "content": original[1], "sort_order": 7},
                )
            )
            target_id = str(start["id"])
            resource = f"/api/{collection}/{target_id}"
            (original_revision,) = await history(client, book_id, target_id)

            unchanged = obj(await save(client, resource, base=original, draft=original))
            assert unchanged == start
            assert await history(client, book_id, target_id) == [original_revision]

            first = ("Edited", "firstneedle")
            second = ("Edited again", "secondneedle")
            with patch.object(changes, "utc_now", return_value="2026-12-04T12:00:00+00:00"):
                saved = obj(await save(client, resource, base=original, draft=first))
                assert (saved["title"], saved["content"], saved["sort_order"]) == (*first, 7)
                assert obj(await save(client, resource, base=original, draft=first)) == saved
                (first_auto,) = [
                    item
                    for item in await history(client, book_id, target_id)
                    if item.source == RevisionSource.AUTOSAVE
                ]
                assert (first_auto.title, first_auto.content) == first

            with patch.object(changes, "utc_now", return_value="2026-12-04T12:04:59+00:00"):
                saved = obj(await save(client, resource, base=first, draft=second))
                assert (saved["title"], saved["content"]) == second
                assert obj(await client.get(resource)) == saved
                assert (
                    "secondneedle"
                    in (
                        await client.get(
                            f"/api/books/{book_id}/search", params={"q": "secondneedle"}
                        )
                    ).text
                )
                assert set(item.id for item in await history(client, book_id, target_id)) == {
                    original_revision.id,
                    first_auto.id,
                }

            third = ("Edited again", "thirdneedle")
            with patch.object(changes, "utc_now", return_value="2026-12-04T12:05:00+00:00"):
                assert (
                    obj(await save(client, resource, base=second, draft=third))["content"]
                    == third[1]
                )
                revisions = await history(client, book_id, target_id)
                assert first_auto in revisions and original_revision in revisions
                assert {
                    item.content for item in revisions if item.source == RevisionSource.AUTOSAVE
                } == {first[1], third[1]}

            with patch.object(changes, "utc_now", return_value="2026-12-04T12:05:01+00:00"):
                manual = obj(await save(client, resource, base=third, draft=third, mode="manual"))
                assert (
                    obj(await save(client, resource, base=second, draft=third, mode="manual"))
                    == manual
                )
            assert {
                item.content
                for item in await history(client, book_id, target_id)
                if item.source == RevisionSource.USER
            } == {original[1], third[1]}
            assert len(await history(client, book_id, target_id)) == 4

            with patch.object(changes, "utc_now", return_value="2026-12-04T12:10:00+00:00"):
                assert (await save(client, resource, base=third, draft=first)).is_success
                assert (await save(client, resource, base=first, draft=third)).is_success
            with patch.object(changes, "utc_now", return_value="2026-12-04T12:10:01+00:00"):
                assert (
                    await save(client, resource, base=third, draft=third, mode="manual")
                ).is_success
            revisions = await history(client, book_id, target_id)
            assert (
                sum(
                    item.source == RevisionSource.USER and item.content == third[1]
                    for item in revisions
                )
                == 2
            )

    asyncio.run(scenario())


def test_document_edits_compare_both_fields_and_serialize_concurrent_writers() -> None:
    async def scenario() -> None:
        async with content_workspace() as (client, settings):
            book_id = identifier(await client.post("/api/books", json={"title": "Book"}))
            chapter_id = identifier(
                await client.post(
                    f"/api/books/{book_id}/chapters",
                    json={"title": "Original", "content": "original"},
                )
            )
            resource = f"/api/chapters/{chapter_id}"
            for base in (("Stale title", "original"), ("Original", "stale body")):
                response = await save(client, resource, base=base, draft=("New", "draft"))
                assert response.status_code == 409
            assert obj(await client.get(resource))["content"] == "original"
            assert len(await history(client, book_id, chapter_id)) == 1

            db = Database(settings.db_path)
            concurrent = Barrier(2, timeout=5)

            def write(draft: str) -> str | None:
                with closing(db.connect()) as conn:
                    concurrent.wait()
                    try:
                        saved, _ = changes.save_document(
                            conn,
                            TargetType.CHAPTER,
                            chapter_id,
                            title="New",
                            content=draft,
                            base_title="Original",
                            base_content="original",
                            manual=False,
                        )
                    except changes.DocumentConflict:
                        return None
                    return saved.content

            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(write, ["draft one", "draft two"]))
            assert results.count(None) == 1
            saved = obj(await client.get(resource))
            assert saved["content"] in results
            revisions = await history(client, book_id, chapter_id)
            assert [
                (item.source, item.content)
                for item in revisions
                if item.source != RevisionSource.USER
            ] == [(RevisionSource.AUTOSAVE, saved["content"])]

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "collection,target_type", [("chapters", TargetType.CHAPTER), ("entries", TargetType.ENTRY)]
)
def test_restore_and_ai_apply_keep_unversioned_current_drafts(
    collection: str, target_type: TargetType
) -> None:
    async def scenario() -> None:
        async with content_workspace() as (client, settings):
            book_id = identifier(await client.post("/api/books", json={"title": "Book"}))
            target_id = identifier(
                await client.post(
                    f"/api/books/{book_id}/{collection}",
                    json={"title": "Original", "content": "original", "sort_order": 3},
                )
            )
            (original,) = await history(client, book_id, target_id)
            resource = f"/api/{collection}/{target_id}"

            with patch.object(changes, "utc_now", return_value="2026-12-04T12:00:00+00:00"):
                await save(
                    client, resource, base=("Original", "original"), draft=("First", "first")
                )
                await save(
                    client, resource, base=("First", "first"), draft=("Before AI", "before ai")
                )
                db = Database(settings.db_path)
                with db.transaction() as conn:
                    pending = changes.create_pending_change(
                        conn,
                        book_id=book_id,
                        target_type=target_type,
                        target_id=target_id,
                        action=PendingAction.UPDATE,
                        title="AI",
                        before_content="before ai",
                        after_content="after ai",
                        payload_json='{"sort_order": 5}',
                    )
                applied = await client.post(f"/api/pending-changes/{pending.id}/apply")
                assert applied.is_success
                await save(
                    client,
                    resource,
                    base=("AI", "after ai"),
                    draft=("Before restore", "before restore"),
                )
                restored = await client.post(
                    f"{resource}/restore", json={"revision_id": original.id}
                )
                assert restored.is_success

            current = obj(await client.get(resource))
            assert (current["title"], current["content"], current["sort_order"]) == (
                "Original",
                "original",
                5,
            )
            revisions = await history(client, book_id, target_id)
            assert original in revisions
            checkpoints = {
                (item.title, item.content): item.snapshot_json
                for item in revisions
                if item.source == RevisionSource.CHECKPOINT
            }
            assert set(checkpoints) == {
                ("Before AI", "before ai"),
                ("Before restore", "before restore"),
            }
            assert '"sort_order": 3' in checkpoints["Before AI", "before ai"]
            assert '"sort_order": 5' in checkpoints["Before restore", "before restore"]
            assert any(item.source == RevisionSource.PENDING_APPLY for item in revisions)
            assert any(item.source == RevisionSource.RESTORE for item in revisions)

    asyncio.run(scenario())
