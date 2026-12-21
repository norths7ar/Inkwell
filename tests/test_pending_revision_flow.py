"""Proposal self-review through the real Agent Loop, global SSE and REST apply."""

import asyncio
import json

import httpx
import pytest

from backend.agent.tools import PROPOSE_ENTRY_EDIT_TOOL, ToolContext
from backend.llm._json import as_list, as_object, get_str, parse_json_object
from backend.storage.db import Database
from backend.storage.models import Visibility
from backend.storage.repos.sessions import create_run
from tests.test_api import (
    completion,
    configure,
    identifier,
    next_event,
    obj,
    sse,
    terminal,
    tool_call,
    workspace,
)
from tests.test_m2_content import content_workspace, review_versions


def test_agent_revises_one_proposal_then_author_applies() -> None:
    async def scenario() -> None:
        chapter_id = ""
        chapter_token = ""
        change_id = ""
        calls = 0

        def upstream(request: httpx.Request) -> httpx.Response:
            nonlocal calls, change_id
            calls += 1
            if calls == 1:
                return tool_call(
                    "propose_chapter_edit",
                    {
                        "action": "update",
                        "target_id": chapter_id,
                        "expected_revision": chapter_token,
                        "edits": [{"search": "旧句", "replace": "初稿"}],
                    },
                )
            messages = as_list(parse_json_object(request.content.decode()).get("messages"))
            assert messages
            last = as_object(messages[-1])
            assert last is not None and last.get("role") == "tool"
            result = parse_json_object(get_str(last, "content") or "")
            if calls == 2:
                change_id = get_str(result, "pending_change_id") or ""
                assert change_id
                return tool_call(
                    "propose_chapter_edit",
                    {
                        "action": "update",
                        "target_id": chapter_id,
                        "expected_revision": chapter_token,
                        "content": "平行稿",
                    },
                )
            if calls == 3:
                assert not result.get("ok") and change_id in str(result)
                return tool_call("read_pending_change", {"change_id": change_id})
            assert result.get("ok") is True
            data = as_object(result.get("data"))
            assert data is not None
            if calls == 4:
                token = get_str(data, "revision_token")
                assert token
                return tool_call(
                    "propose_chapter_edit",
                    {
                        "change_id": change_id,
                        "expected_revision": token,
                        "edits": [{"search": "初稿", "replace": "定稿"}],
                    },
                )
            assert calls == 5
            assert data["id"] == change_id
            assert data["after_content"] == "保留行  \n定稿\n末行\n"
            return completion("已修订原建议")

        async with workspace(upstream) as (app, client, _):
            book, model, session = await configure(client)
            chapter_id = identifier(
                await client.post(
                    f"/api/books/{book}/chapters",
                    json={"title": "片段改稿", "content": "保留行  \n旧句\n末行\n"},
                )
            )
            chapter_token = (await client.get(f"/api/chapters/{chapter_id}")).json()[
                "revision_token"
            ]
            async with sse(app) as stream:
                run = identifier(
                    await client.post(
                        f"/api/sessions/{session}/runs",
                        json={"text": "改稿并自查", "model_id": model},
                    )
                )
                await terminal(client, run, "completed")
                created = 0
                updated = 0
                refreshed = False
                while True:
                    _, name, event = await next_event(stream)
                    if name in ("pending_change_created", "pending_change_updated"):
                        assert event["book_id"] == book and event["session_id"] == session
                        assert event["run_id"] == run
                        change = as_object(event.get("change"))
                        assert change is not None and change["id"] == change_id
                        created += name == "pending_change_created"
                        updated += name == "pending_change_updated"
                    if name == "content_changed" and event.get("resource") == "pending_change":
                        refreshed = True
                    if name == "run_done":
                        break
                assert (created, updated) == (1, 1)
                assert refreshed
            pending = (await client.get(f"/api/books/{book}/pending-changes")).json()
            assert len(pending) == 1 and pending[0]["id"] == change_id
            assert obj(await client.get(f"/api/chapters/{chapter_id}"))["content"] == (
                "保留行  \n旧句\n末行\n"
            )
            applied = obj(
                await client.post(
                    f"/api/pending-changes/{change_id}/apply",
                    json=await review_versions(client, change_id),
                )
            )
            assert applied["status"] == "applied"
            assert obj(await client.get(f"/api/chapters/{chapter_id}"))["content"] == (
                "保留行  \n定稿\n末行\n"
            )
            revisions = (
                await client.get(
                    f"/api/books/{book}/revisions",
                    params={"target_type": "chapter", "target_id": chapter_id},
                )
            ).json()
            assert any(
                row["source"] == "pending_apply" and row["pending_change_id"] == change_id
                for row in revisions
            )

    asyncio.run(scenario())


@pytest.mark.anyio
async def test_author_reconsiders_deletion_after_revising_the_entry() -> None:
    async with content_workspace() as (client, settings):
        book, _, session = await configure(client)
        base = f"/api/books/{book}"
        entry = obj(
            await client.post(f"{base}/entries", json={"title": "备选桥段", "content": "旧设想"})
        )
        document = f"/api/entries/{entry['id']}"
        inbox = f"{base}/pending-changes"
        delete = {
            "target_type": "entry",
            "target_id": entry["id"],
            "action": "delete",
            "source": "Codex",
        }
        assert (await client.post(inbox, json=delete)).status_code == 422
        proposal = obj(
            await client.post(inbox, json={**delete, "expected_revision": entry["revision_token"]})
        )
        url = f"/api/pending-changes/{proposal['id']}"
        assert (
            await client.post(
                f"{url}/apply", json={"expected_revision": proposal["revision_token"]}
            )
        ).status_code == 409
        reviewed = {
            "expected_revision": proposal["revision_token"],
            "expected_document_revision": entry["revision_token"],
        }
        (await client.patch(document, json={"content": "旧设想\n新伏笔"})).raise_for_status()
        assert (await client.post(f"{url}/apply", json=reviewed)).status_code == 409
        assert (await client.patch(url, json={**reviewed, "action": "delete"})).status_code == 409
        preview = (await client.get(url)).raise_for_status().json()["preview"]
        assert preview["status"] == "conflict"

        # The built-in agent confirms the latest text on the same external suggestion.
        db = Database(settings.db_path)
        with db.transaction() as conn:
            run = create_run(conn, book_id=book, session_id=session)
        ctx = ToolContext(db, book, session, run.id, Visibility.LOCAL)
        result = PROPOSE_ENTRY_EDIT_TOOL.execute(
            ctx,
            json.dumps(
                {
                    "change_id": proposal["id"],
                    "action": "delete",
                    "expected_revision": proposal["revision_token"],
                    "expected_document_revision": preview["document_revision"],
                }
            ),
        )
        confirmed = result.updated_change
        assert confirmed is not None and confirmed.id == proposal["id"], result.content
        assert confirmed.before_content == "旧设想\n新伏笔"
        assert confirmed.preview and confirmed.preview.status == "clean"

        # The author wants to keep the new material. A stale delete button must not apply even the new edit.
        reviewed = {
            "expected_revision": confirmed.revision_token,
            "expected_document_revision": confirmed.preview.document_revision,
        }
        revised = obj(
            await client.patch(url, json={**reviewed, "action": "update", "content": "新伏笔"})
        )
        assert revised["id"] == confirmed.id and revised["action"] == "update"
        assert (await client.post(f"{url}/apply", json=reviewed)).status_code == 409
        assert obj(await client.get(document))["content"] == "旧设想\n新伏笔"
        (
            await client.post(
                f"{url}/apply", json={**reviewed, "expected_revision": revised["revision_token"]}
            )
        ).raise_for_status()
        assert obj(await client.get(document))["content"] == "新伏笔"


@pytest.mark.anyio
async def test_private_entry_stays_private_through_revision_and_acceptance() -> None:
    async with workspace() as (_, client, _):
        book = identifier(await client.post("/api/books", json={"title": "书"}))
        draft = obj(
            await client.post(
                f"/api/books/{book}/pending-changes",
                json={
                    "source": "Codex",
                    "target_type": "entry",
                    "action": "create",
                    "kind": "character",
                    "category": "北江",
                    "visibility": "private",
                    "title": "摆渡人",
                    "content": "他认得来客。",
                },
            )
        )
        url = f"/api/pending-changes/{draft['id']}"
        revised = obj(
            await client.patch(
                url,
                json={"expected_revision": draft["revision_token"], "content": "他认得那把伞。"},
            )
        )
        applied = obj(
            await client.post(f"{url}/apply", json={"expected_revision": revised["revision_token"]})
        )
        saved = obj(await client.get(f"/api/entries/{applied['target_id']}"))
        assert (saved["visibility"], saved["category"], saved["content"]) == (
            "private",
            "北江",
            "他认得那把伞。",
        )


@pytest.mark.anyio
async def test_organize_after_author_changes_rules_and_entry_visibility() -> None:
    async with workspace() as (_, client, _):
        book = obj(await client.post("/api/books", json={"title": "书"}))
        base = f"/api/books/{book['id']}"
        entry = obj(await client.post(f"{base}/entries", json={"title": "旧事", "content": "雨夜"}))
        target = f"/api/entries/{entry['id']}"
        for url, original, author, requested, agreed in (
            (
                base,
                book,
                {"rules_markdown": "限知视角"},
                {"rules_markdown": "短句"},
                {"rules_markdown": "限知视角，短句"},
            ),
            (
                target,
                entry,
                {"visibility": "private"},
                {"category": "前史", "visibility": "global"},
                {"category": "前史"},
            ),
        ):
            (await client.patch(url, json=author)).raise_for_status()
            stale = await client.patch(
                url, json={**requested, "expected_revision": original["revision_token"]}
            )
            assert stale.status_code == 409
            current = obj(await client.get(url))
            assert author.items() <= current.items()
            if url == target:
                assert current["category"] == ""
            (
                await client.patch(
                    url, json={**agreed, "expected_revision": current["revision_token"]}
                )
            ).raise_for_status()
        assert obj(await client.get(base))["rules_markdown"] == "限知视角，短句"
        saved = obj(await client.get(target))
        assert (saved["visibility"], saved["category"], saved["content"]) == (
            "private",
            "前史",
            "雨夜",
        )


@pytest.mark.anyio
async def test_recover_draft_and_author_edits_after_two_deletion_decisions() -> None:
    async with workspace() as (_, client, _):
        book = identifier(await client.post("/api/books", json={"title": "书"}))
        base = f"/api/books/{book}"
        entry = obj(
            await client.post(
                f"{base}/entries",
                json={"title": "渡口", "content": "旧灯\n过江", "category": "地点"},
            )
        )
        target = f"/api/entries/{entry['id']}"
        inbox = f"{base}/pending-changes"
        change_id = identifier(
            await client.post(
                inbox,
                json={
                    "source": "Codex",
                    "target_type": "entry",
                    "target_id": entry["id"],
                    "expected_revision": entry["revision_token"],
                    "action": "update",
                    "content": "纸灯\n过江",
                    "title": "渡船",
                },
            )
        )
        url = f"/api/pending-changes/{change_id}"
        detail = (await client.get(url)).raise_for_status().json()
        (
            await client.patch(
                url,
                json={
                    "expected_revision": detail["revision_token"],
                    "title": "北江渡口",
                },
            )
        ).raise_for_status()
        deletion = obj(
            await client.patch(
                url, json={**await review_versions(client, change_id), "action": "delete"}
            )
        )
        assert deletion["has_previous_draft"] and "纸灯" not in str(deletion)
        (await client.patch(target, json={"content": "旧灯\n乘船过江"})).raise_for_status()
        (await client.delete(target)).raise_for_status()
        assert (await client.get(inbox, params={"status": "pending"})).json() == []
        (
            await client.post(
                f"{base}/trash/restore", json={"target_type": "entry", "target_id": entry["id"]}
            )
        ).raise_for_status()
        saved = await review_versions(client, change_id)
        restored = obj(
            await client.patch(url, json={**saved, "action": "update", "restore_draft": True})
        )
        assert restored["id"] == change_id and restored["after_content"] == "纸灯\n过江"
        assert (await client.post(f"{url}/apply", json=saved)).status_code == 409
        (
            await client.post(f"{url}/apply", json=await review_versions(client, change_id))
        ).raise_for_status()
        current = obj(await client.get(target))
        assert (current["content"], current["category"], current["title"]) == (
            "纸灯\n乘船过江",
            "地点",
            "北江渡口",
        )


@pytest.mark.anyio
async def test_author_continues_writing_while_reviewing_a_chapter() -> None:
    async with workspace() as (_, client, _):
        book = identifier(await client.post("/api/books", json={"title": "书"}))
        base = f"/api/books/{book}"
        chapter = obj(
            await client.post(f"{base}/chapters", json={"title": "相识", "content": "初见\n\n告别"})
        )
        current = f"/api/chapters/{chapter['id']}"
        proposal = obj(
            await client.post(
                f"{base}/pending-changes",
                json={
                    "target_type": "chapter",
                    "target_id": chapter["id"],
                    "action": "update",
                    "source": "Codex",
                    "expected_revision": chapter["revision_token"],
                    "content": "偶遇\n江面起雾。\n\n告别",
                },
            )
        )
        url = f"/api/pending-changes/{proposal['id']}"

        async def review(ending: str) -> dict[str, str]:
            preview = (await client.get(url)).raise_for_status().json()["preview"]
            assert preview["current_content"] == f"偶遇\n\n{ending}"
            assert preview["merged_content"] == f"偶遇\n江面起雾。\n\n{ending}"
            return {
                "expected_revision": str(proposal["revision_token"]),
                "expected_document_revision": preview["document_revision"],
            }

        (await client.patch(current, json={"content": "偶遇\n\n道别"})).raise_for_status()
        reviewed = await review("道别")
        (await client.patch(current, json={"content": "偶遇\n\n下次见"})).raise_for_status()
        assert (await client.post(f"{url}/apply", json=reviewed)).status_code == 409
        (await client.post(f"{url}/apply", json=await review("下次见"))).raise_for_status()
        assert obj(await client.get(current))["content"] == "偶遇\n江面起雾。\n\n下次见"


@pytest.mark.anyio
async def test_one_pending_entry_across_clients_rejection_and_rebase() -> None:
    async with workspace() as (_, client, _):
        book = identifier(await client.post("/api/books", json={"title": "书"}))
        base = f"/api/books/{book}"
        entry = obj(
            await client.post(f"{base}/entries", json={"title": "长卿", "content": "身高178"})
        )
        current = f"/api/entries/{entry['id']}"
        inbox = f"{base}/pending-changes"

        async def propose(source: str, content: str = "身高173") -> httpx.Response:
            return await client.post(
                inbox,
                json={
                    "target_type": "entry",
                    "target_id": entry["id"],
                    "action": "update",
                    "source": source,
                    "expected_revision": entry["revision_token"],
                    "content": content,
                },
            )

        first_id = identifier(await propose("Codex"))
        first = f"/api/pending-changes/{first_id}"
        duplicate = await propose("Antigravity")
        assert duplicate.status_code == 409
        assert duplicate.json()["detail"]["change_id"] == first_id
        entry = obj(await client.patch(current, json={"content": "身高175"}))
        assert (
            await client.post(f"{first}/apply", json=await review_versions(client, first_id))
        ).status_code == 409
        (await client.post(f"{first}/reject")).raise_for_status()
        second = f"/api/pending-changes/{identifier(await propose('Antigravity'))}"
        assert (await client.post(f"{first}/reopen")).status_code == 409
        (await client.patch(current, json={"content": "身高176"})).raise_for_status()
        detail = (await client.get(second)).raise_for_status().json()
        assert detail["preview"]["status"] == "conflict"
        draft = {
            "expected_revision": detail["revision_token"],
            "expected_document_revision": detail["preview"]["document_revision"],
            "content": "身高176，身形纤细\n",
        }
        (await client.patch(second, json=draft)).raise_for_status()
        revised = (await client.get(second)).raise_for_status().json()
        assert revised["id"] == detail["id"] and revised["before_content"] == "身高176"
        (
            await client.post(
                f"{second}/apply",
                json={
                    "expected_revision": revised["revision_token"],
                    "expected_document_revision": revised["preview"]["document_revision"],
                },
            )
        ).raise_for_status()
        entry = obj(await client.get(current))
        assert entry["content"] == draft["content"]

        # Inserting at the same position is ambiguous until the author includes the suggestion.
        text = draft["content"] + "戴眼镜"
        third = f"/api/pending-changes/{identifier(await propose('Codex', text))}"
        (
            await client.patch(current, json={"content": draft["content"] + "低马尾\n"})
        ).raise_for_status()
        assert (await client.get(third)).json()["preview"]["status"] == "conflict"
        history = f"{base}/revisions"
        before = (await client.get(history)).raise_for_status().json()
        (await client.patch(current, json={"content": text})).raise_for_status()
        included = (await client.get(third)).raise_for_status().json()
        assert included["status"] == "applied"
        assert len((await client.get(history)).raise_for_status().json()) == len(before) + 1
        assert (await client.get(inbox, params={"status": "pending"})).json() == []
