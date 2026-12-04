"""Review applies only proposed fields, protects current work, and permits rejected retries."""

import asyncio

import pytest

from backend.agent import pending
from backend.storage.db import Database
from backend.storage.models import PendingAction, TargetType
from backend.storage.repos import changes
from tests.test_api import identifier, obj
from tests.test_m2_content import content_workspace, history


@pytest.mark.parametrize(
    "collection,target_type", [("chapters", TargetType.CHAPTER), ("entries", TargetType.ENTRY)]
)
def test_body_proposal_preserves_later_title_and_organization(
    collection: str, target_type: TargetType
) -> None:
    async def scenario() -> None:
        async with content_workspace() as (client, settings):
            book = identifier(await client.post("/api/books", json={"title": "书"}))
            target = identifier(
                await client.post(
                    f"/api/books/{book}/{collection}",
                    json={"title": "旧标题", "content": "旧正文", "sort_order": 1},
                )
            )
            resource = f"/api/{collection}/{target}"
            db = Database(settings.db_path)
            with db.transaction() as conn:
                proposal = changes.create_pending_change(
                    conn,
                    book_id=book,
                    target_type=target_type,
                    target_id=target,
                    action=PendingAction.UPDATE,
                    title="旧标题",
                    before_content="旧正文",
                    after_content="建议正文",
                    payload_json='{"sort_order":1}',
                )
            assert proposal.field_changes == []
            await client.patch(resource, json={"title": "作者的新标题", "sort_order": 8})
            result = await client.post(
                f"/api/pending-changes/{proposal.id}/apply",
                json={"expected_revision": proposal.revision_token},
            )
            assert result.status_code == 200, result.text
            current = obj(await client.get(resource))
            assert (current["title"], current["content"], current["sort_order"]) == (
                "作者的新标题",
                "建议正文",
                8,
            )

    asyncio.run(scenario())


def test_metadata_proposal_exposes_exact_fields_and_rejects_conflicting_edits() -> None:
    async def scenario() -> None:
        async with content_workspace() as (client, settings):
            book = identifier(await client.post("/api/books", json={"title": "书"}))
            target = identifier(
                await client.post(
                    f"/api/books/{book}/entries",
                    json={"title": "人物", "content": "原文", "category": "旧组"},
                )
            )
            db = Database(settings.db_path)
            with db.transaction() as conn:
                proposal = changes.create_pending_change(
                    conn,
                    book_id=book,
                    target_type=TargetType.ENTRY,
                    target_id=target,
                    action=PendingAction.UPDATE,
                    title="改名",
                    before_content="原文",
                    after_content="原文",
                    payload_json='{"category":"新组"}',
                )
            detail = obj(await client.get(f"/api/pending-changes/{proposal.id}"))
            assert detail["field_changes"] == [
                {"field": "title", "before": "人物", "after": "改名"},
                {"field": "category", "before": "旧组", "after": "新组"},
            ]
            await client.patch(
                f"/api/entries/{target}", json={"category": "作者分组", "content": "作者续写"}
            )
            conflict = await client.post(f"/api/pending-changes/{proposal.id}/apply")
            assert conflict.status_code == 409 and "分类已变化" in conflict.text
            assert obj(await client.get(f"/api/entries/{target}"))["title"] == "人物"
            await client.patch(f"/api/entries/{target}", json={"category": "旧组"})
            result = await client.post(f"/api/pending-changes/{proposal.id}/apply")
            assert result.status_code == 200, result.text
            current = obj(await client.get(f"/api/entries/{target}"))
            assert (current["title"], current["content"], current["category"]) == (
                "改名",
                "作者续写",
                "新组",
            )

    asyncio.run(scenario())


def test_rejected_proposal_can_return_without_rebasing_or_applying_stale_preview() -> None:
    async def scenario() -> None:
        async with content_workspace() as (client, settings):
            book = identifier(await client.post("/api/books", json={"title": "书"}))
            target = identifier(
                await client.post(
                    f"/api/books/{book}/chapters", json={"title": "原题", "content": "原文"}
                )
            )
            db = Database(settings.db_path)
            with db.transaction() as conn:
                proposal = changes.create_pending_change(
                    conn,
                    book_id=book,
                    target_type=TargetType.CHAPTER,
                    target_id=target,
                    action=PendingAction.UPDATE,
                    title="原题",
                    before_content="原文",
                    after_content="初稿",
                )
                revised = pending.revise(conn, proposal, proposal.revision_token, "定稿", "新题")
            assert revised.field_changes[0].before == "原题"
            assert revised.field_changes[0].after == "新题"
            for action in ("apply", "reject"):
                stale = await client.post(
                    f"/api/pending-changes/{proposal.id}/{action}",
                    json={"expected_revision": proposal.revision_token},
                )
                assert stale.status_code == 409 and "已更新" in stale.text
            rejected = obj(
                await client.post(
                    f"/api/pending-changes/{proposal.id}/reject",
                    json={"expected_revision": revised.revision_token},
                )
            )
            await client.patch(f"/api/chapters/{target}", json={"content": "作者改稿"})
            reopened = obj(
                await client.post(
                    f"/api/pending-changes/{proposal.id}/reopen",
                    json={"expected_revision": rejected["revision_token"]},
                )
            )
            assert reopened["status"] == "pending" and reopened["resolved_at"] is None
            assert (
                reopened["before_content"] == "原文"
                and reopened["payload_json"] == proposal.payload_json
            )
            assert obj(await client.get(f"/api/chapters/{target}"))["content"] == "作者改稿"
            failed = await client.post(f"/api/pending-changes/{proposal.id}/apply")
            assert failed.status_code == 409 and "正文已变化" in failed.text
            assert (
                await client.post(f"/api/pending-changes/{proposal.id}/reopen")
            ).status_code == 409

    asyncio.run(scenario())


def test_history_restore_ignores_deleted_historical_volume_and_never_recreates_permanent_deletion() -> (
    None
):
    async def scenario() -> None:
        async with content_workspace() as (client, _):
            book = identifier(await client.post("/api/books", json={"title": "书"}))
            volume = identifier(
                await client.post(f"/api/books/{book}/volumes", json={"title": "旧卷"})
            )
            target = identifier(
                await client.post(
                    f"/api/books/{book}/chapters",
                    json={"title": "旧标题", "content": "旧正文", "volume_id": volume},
                )
            )
            original = (await history(client, book, target))[0]
            await client.patch(
                f"/api/chapters/{target}",
                json={"title": "新标题", "content": "新正文", "sort_order": 8},
            )
            deleted = await client.delete(f"/api/volumes/{volume}")
            assert deleted.status_code == 204
            restored = await client.post(
                f"/api/chapters/{target}/restore", json={"revision_id": original.id}
            )
            assert restored.status_code == 200, restored.text
            current = obj(await client.get(f"/api/chapters/{target}"))
            assert current["volume_id"] is None and current["sort_order"] == 8
            assert current["title"] == "旧标题" and current["content"] == "旧正文"
            revisions = await history(client, book, target)
            assert any(item.title == "新标题" and item.content == "新正文" for item in revisions)
            await client.delete(f"/api/chapters/{target}")
            removed = await client.delete(f"/api/books/{book}/trash/chapter/{target}")
            assert removed.status_code == 204
            failed = await client.post(
                f"/api/chapters/{target}/restore", json={"revision_id": original.id}
            )
            assert failed.status_code == 404

    asyncio.run(scenario())
