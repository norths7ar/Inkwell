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
            assert chapter["matches"] == [
                {
                    "from": 10,
                    "to": 17,
                    "text": literal,
                    "before": "🌙\n<body>[",
                    "after": f"] {literal}<i>",
                    "excerpt": excerpt,
                    "excerpt_from": 10,
                    "excerpt_to": 17,
                    "context_unique": True,
                },
                {
                    "from": 19,
                    "to": 26,
                    "text": literal,
                    "before": f"🌙\n<body>[{literal}] ",
                    "after": "<i>",
                    "excerpt": excerpt,
                    "excerpt_from": 19,
                    "excerpt_to": 26,
                    "context_unique": True,
                },
            ]
            assert hits[entry_id]["title_matches"] == [{"from": 3, "to": 10}]
            assert hits[entry_id]["matches"] == []
            assert (
                hits[entry_id]["updated_at"]
                == obj(await client.get(f"/api/entries/{entry_id}"))["updated_at"]
            )

    asyncio.run(scenario())


def test_search_context_is_bounded_and_short_terms_are_literal() -> None:
    with tool_workspace() as ctx, ctx.db.transaction() as conn:
        body = "甲" * 25 + "🎉" + "甲" * 23 + "%山月山月aAaAa" + "尾" * 30
        chapter = content.create_chapter(conn, book_id=ctx.book_id, title="Chapter", content=body)
        for term, expected in (
            ("山", [(51, 52, "山"), (53, 54, "山")]),
            ("山月", [(51, 53, "山月"), (53, 55, "山月")]),
            ("%", [(50, 51, "%")]),
            ("_", []),
            ("AA", [(55, 57, "aA"), (57, 59, "aA")]),
        ):
            page = content.search_book_content_page(conn, ctx.book_id, term)
            if not expected:
                assert page.items == []
                continue
            [hit] = page.items
            assert hit.updated_at == chapter.updated_at
            assert [(match.from_, match.to, match.text) for match in hit.matches] == expected
            for match in hit.matches:
                assert len(match.before) == len(match.after) == 24
                assert match.excerpt == match.before + match.text + match.after
                expected_excerpt_from = 25 if term == "%" else 24
                assert match.excerpt_from == expected_excerpt_from
                assert match.excerpt_to == expected_excerpt_from + len(match.text)


def test_search_marks_repeated_context_as_ambiguous() -> None:
    with tool_workspace() as ctx, ctx.db.transaction() as conn:
        repeated = "甲" * 24 + "月亮" + "乙" * 24
        unique = "丙" * 24 + "月亮" + "丁" * 24
        content.create_chapter(
            conn,
            book_id=ctx.book_id,
            title="Repeated context",
            content=f"{repeated}\n{repeated}\n{unique}",
        )
        [hit] = content.search_book_content_page(conn, ctx.book_id, "月亮").items
        assert [match.excerpt for match in hit.matches] == [repeated, repeated, unique]
        assert [match.context_unique for match in hit.matches] == [False, False, True]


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
                assert await page(term, 24) == SearchPage(
                    items=[], has_more=False, next_offset=None
                )
            assert await page(" \t ") == SearchPage(items=[], has_more=False, next_offset=None)
            assert (await client.get(url, params={"q": "needle", "offset": -1})).status_code == 422
            assert (
                await client.get("/api/books/missing/search", params={"q": "needle"})
            ).status_code == 404

    asyncio.run(scenario())


def test_ai_search_retains_visibility_and_legacy_snippet_format() -> None:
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

        for query, snippet in (("needle", "左 [NeEdLe] 山月 右"), ("山月", "左 NeEdLe 山月 右")):
            result = SEARCH_CONTENT_TOOL.execute(ctx, json.dumps({"query": query}))
            assert not result.is_error
            assert json.loads(result.content) == {
                "ok": True,
                "data": {
                    "hits": [
                        {
                            "target_type": "chapter",
                            "target_id": chapter.id,
                            "title": "章",
                            "snippet": snippet,
                        }
                    ]
                },
            }
