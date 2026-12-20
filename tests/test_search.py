"""Full-book search ranges, paging, and the compatible AI search tool."""

import asyncio
import json

from pydantic import TypeAdapter

from backend.agent.tools import SEARCH_CONTENT_TOOL
from backend.storage.db import Database
from backend.storage.models import EntryKind, SearchPage, Visibility
from backend.storage.repos import content
from tests.test_api import identifier, obj
from tests.test_edit_tools import tool_workspace
from tests.test_m2_content import content_workspace


def test_search_api_reports_literal_utf16_ranges_and_plain_excerpts() -> None:
    async def scenario() -> None:
        async with content_workspace() as (client, _):
            book_id = identifier(await client.post("/api/books", json={"title": "Search"}))
            literal = r'"A%_\["'
            title = f"🎉 {literal}"
            body = f"🌙\r\n<body>[{literal}] {literal}<i>"
            chapter_id = identifier(
                await client.post(
                    f"/api/books/{book_id}/chapters", json={"title": title, "content": body}
                )
            )
            entry_id = identifier(
                await client.post(
                    f"/api/books/{book_id}/entries",
                    json={"title": title, "kind": "note", "content": "No body match."},
                )
            )

            response = await client.get(
                f"/api/books/{book_id}/search", params={"q": f" {literal.lower()} "}
            )
            page = obj(response)
            assert page["has_more"] is False and page["next_offset"] is None
            items = page["items"]
            assert isinstance(items, list) and len(items) == 2
            hits = {item["target_id"]: item for item in items if isinstance(item, dict)}
            chapter = hits[chapter_id]
            assert (
                chapter["updated_at"]
                == obj(await client.get(f"/api/chapters/{chapter_id}"))["updated_at"]
            )
            assert chapter["title_matches"] == [{"from": 3, "to": 10}]
            excerpt = body.replace("\r\n", "\n")
            assert chapter["snippet"] == excerpt
            matches = chapter["matches"]
            assert isinstance(matches, list)
            assert [(m["from"], m["to"]) for m in matches if isinstance(m, dict)] == [
                (10, 17),
                (19, 26),
            ]
            assert hits[entry_id]["title_matches"] == [{"from": 3, "to": 10}]
            assert hits[entry_id]["matches"] == []
            # Editing the chapter should remove its old matches from the index.
            (
                await client.patch(
                    f"/api/chapters/{chapter_id}", json={"title": "renamed", "content": "revised"}
                )
            ).raise_for_status()
            current = (
                (await client.get(f"/api/books/{book_id}/search", params={"q": literal}))
                .raise_for_status()
                .json()
            )
            assert [hit["target_id"] for hit in current["items"]] == [entry_id]

    asyncio.run(scenario())


def test_search_paginates_both_query_paths_in_stable_order() -> None:
    async def scenario() -> None:
        async with content_workspace() as (client, settings):
            with Database(settings.db_path).transaction() as conn:
                book = content.create_book(conn, title="Search")
                other = content.create_book(conn, title="Other book")
                body = "needle 山月"
                expected_ids = [f"chapter-{i:02d}" for i in range(24)]
                for chapter_id in reversed(expected_ids):
                    content.create_chapter(
                        conn, book_id=book.id, title="章", content=body, chapter_id=chapter_id
                    )
                deleted = content.create_chapter(conn, book_id=book.id, title="章", content=body)
                content.delete_chapter(conn, deleted.id)
                content.create_chapter(conn, book_id=other.id, title="章", content=body)

            url = f"/api/books/{book.id}/search"
            adapter = TypeAdapter(SearchPage)

            async def page(term: str, offset: int = 0) -> SearchPage:
                response = await client.get(url, params={"q": term, "offset": offset})
                response.raise_for_status()
                return adapter.validate_json(response.content)

            for term in ("needle", "山月"):
                first = await page(term)
                assert first.has_more and first.next_offset == 20
                assert [hit.target_id for hit in first.items] == expected_ids[:20]
                assert await page(term) == first
                following = await page(term, first.next_offset)
                assert not following.has_more and following.next_offset is None
                assert [hit.target_id for hit in following.items] == expected_ids[20:]

    asyncio.run(scenario())


def test_ai_search_returns_only_visible_documents() -> None:
    with tool_workspace(scope=Visibility.LOCAL) as ctx:
        with ctx.db.transaction() as conn:
            chapter = content.create_chapter(
                conn, book_id=ctx.book_id, title="章", content="左 NeEdLe 山月 右"
            )
            content.create_entry(
                conn,
                book_id=ctx.book_id,
                kind=EntryKind.NOTE,
                title="Hidden",
                content="needle 山月",
                visibility=Visibility.GLOBAL,
            )

        for query in ("needle", "山月"):
            result = SEARCH_CONTENT_TOOL.execute(ctx, json.dumps({"query": query}))
            assert not result.is_error
            hits = json.loads(result.content)["data"]["hits"]
            assert [hit["target_id"] for hit in hits] == [chapter.id]
