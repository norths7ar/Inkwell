"""Private entries remain author-visible but never enter AI retrieval."""

import asyncio
import json

import httpx
import pytest

from backend.agent.tools import (
    LIST_PENDING_CHANGES_TOOL,
    PROPOSE_ENTRY_EDIT_TOOL,
    READ_ENTRIES_TOOL,
    READ_PENDING_CHANGE_TOOL,
    SEARCH_CONTENT_TOOL,
)
from backend.storage.models import EntryKind, EntryVisibility, Visibility
from backend.storage.repos import content
from backend.storage.repos.changes import document_revision_token
from tests.test_api import completion, configure, identifier, terminal, workspace
from tests.test_edit_tools import tool_workspace


@pytest.mark.parametrize("scope", [Visibility.LOCAL, Visibility.GLOBAL])
def test_ai_tools_only_return_entries_in_scope(scope: Visibility) -> None:
    with tool_workspace(scope=scope) as ctx:
        with ctx.db.transaction() as conn:
            entries = {
                visibility: content.create_entry(
                    conn,
                    book_id=ctx.book_id,
                    kind=EntryKind.NOTE,
                    title=f"{visibility.value} marker",
                    content="needle 月",
                    visibility=visibility,
                    sort_order=position,
                )
                for position, visibility in enumerate(
                    [EntryVisibility.PRIVATE, EntryVisibility.GLOBAL, EntryVisibility.LOCAL]
                )
            }

        visible_ids = {entries[EntryVisibility.LOCAL].id}
        if scope == Visibility.GLOBAL:
            visible_ids.add(entries[EntryVisibility.GLOBAL].id)
        listed = READ_ENTRIES_TOOL.execute(ctx, "{}")
        assert not listed.is_error
        assert {
            entry["id"] for entry in json.loads(listed.content)["data"]["entries"]
        } == visible_ids
        for query in ("needle", "月"):
            result = SEARCH_CONTENT_TOOL.execute(
                ctx, json.dumps({"query": query, "limit": len(visible_ids)})
            )
            assert not result.is_error
            assert {hit["target_id"] for hit in json.loads(result.content)["data"]["hits"]} == (
                visible_ids
            )
        private = entries[EntryVisibility.PRIVATE]
        assert READ_ENTRIES_TOOL.execute(ctx, json.dumps({"entry_id": private.id})).is_error
        assert PROPOSE_ENTRY_EDIT_TOOL.execute(
            ctx,
            json.dumps(
                {
                    "action": "update",
                    "target_id": private.id,
                    "expected_revision": document_revision_token(private),
                    "content": "modified",
                }
            ),
        ).is_error
        assert PROPOSE_ENTRY_EDIT_TOOL.execute(
            ctx,
            json.dumps(
                {"action": "create", "title": "private", "content": "新稿", "visibility": "private"}
            ),
        ).is_error

        local = entries[EntryVisibility.LOCAL]
        proposed = PROPOSE_ENTRY_EDIT_TOOL.execute(
            ctx,
            json.dumps(
                {
                    "action": "update",
                    "target_id": local.id,
                    "expected_revision": document_revision_token(local),
                    "content": "proposal",
                }
            ),
        )
        assert proposed.created_change is not None
        proposal = proposed.created_change
        with ctx.db.transaction() as conn:
            content.update_entry(conn, local.id, visibility=EntryVisibility.PRIVATE)
        listed_proposals = LIST_PENDING_CHANGES_TOOL.execute(ctx, "{}")
        assert json.loads(listed_proposals.content)["data"]["changes"] == []
        assert READ_PENDING_CHANGE_TOOL.execute(
            ctx, json.dumps({"change_id": proposal.id})
        ).is_error


def test_private_entry_blocks_new_references_but_preserves_sent_snapshots() -> None:
    async def scenario() -> None:
        requests: list[str] = []

        def upstream(request: httpx.Request) -> httpx.Response:
            text = request.content.decode()
            requests.append(text)
            if "你负责压缩小说写作会话" in text:
                return completion(
                    '{"objective":"","facts":[],"decisions":[],"open_questions":[],"next_steps":[]}'
                )
            return completion()

        async with workspace(upstream) as (_, client, _):
            book, model, session = await configure(client)
            (
                await client.post("/api/model-configuration", json={"default_model_id": model})
            ).raise_for_status()
            (
                await client.patch(
                    f"/api/sessions/{session}",
                    json={"visibility_scope": "global", "title": "Visibility regression"},
                )
            ).raise_for_status()
            entries_url = f"/api/books/{book}/entries"
            entry_id = identifier(
                await client.post(
                    entries_url,
                    json={
                        "title": "private-title",
                        "content": "private-body",
                        "visibility": "global",
                    },
                )
            )
            entry_url = f"/api/entries/{entry_id}"
            runs_url = f"/api/sessions/{session}/runs"
            reference = {
                "target_type": "entry",
                "target_id": entry_id,
                "selected_text": "private-excerpt",
            }
            run = identifier(
                await client.post(
                    runs_url, json={"text": "First", "model_id": model, "references": [reference]}
                )
            )
            await terminal(client, run, "completed")
            assert "private-excerpt" in requests[-1]
            assert "private-body" not in requests[-1]
            assert (
                await client.patch(f"/api/sessions/{session}", json={"visibility_scope": "local"})
            ).status_code == 409

            (await client.patch(entry_url, json={"visibility": "private"})).raise_for_status()
            by_id = (await client.get(entry_url)).raise_for_status().json()
            assert by_id["visibility"] == "private" and by_id["content"] == "private-body"
            by_visibility = (
                await client.get(entries_url, params={"visibility": "private"})
            ).raise_for_status()
            assert {entry["id"] for entry in by_visibility.json()} == {entry_id}
            found = await client.get(f"/api/books/{book}/search", params={"q": "private-body"})
            assert entry_id in found.raise_for_status().text
            exported = await client.get(f"/api/books/{book}/export")
            imported_id = identifier(
                await client.post(
                    "/api/books/import",
                    content=exported.raise_for_status().content,
                    headers={"content-type": "application/zip"},
                )
            )
            imported = (
                await client.get(f"/api/books/{imported_id}/entries?view=full")
            ).raise_for_status()
            assert imported.json()[0]["visibility"] == "private"
            assert imported.json()[0]["content"] == "private-body"

            denied = await client.post(
                runs_url, json={"text": "Denied", "model_id": model, "references": [reference]}
            )
            assert denied.status_code == 403 and len(requests) == 1
            next_run = identifier(
                await client.post(runs_url, json={"text": "Next", "model_id": model})
            )
            await terminal(client, next_run, "completed")
            compacted = await client.post(
                f"/api/sessions/{session}/compact", json={"keep_recent_turns": 1}
            )
            compacted.raise_for_status()
            assert len(requests) == 3
            assert all("private-excerpt" in request for request in requests[1:])
            history = (await client.get(f"/api/sessions/{session}/messages")).raise_for_status()
            assert "private-excerpt" in history.text

    asyncio.run(scenario())
