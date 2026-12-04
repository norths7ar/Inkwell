"""Book settings save the cover and metadata together without rewriting legacy data."""

import asyncio
from base64 import b64encode

from backend.storage.db import Database
from tests.test_api import identifier, obj
from tests.test_m2_content import content_workspace


def test_book_settings_reject_partial_saves_and_preserve_description() -> None:
    def cover(data: bytes) -> dict[str, str]:
        return {"media_type": "image/png", "data": b64encode(data).decode("ascii")}

    async def scenario() -> None:
        async with content_workspace() as (client, settings):
            covers = settings.attachments_dir / "covers"
            with Database(settings.db_path).transaction() as conn:
                conn.execute("""
                    CREATE TRIGGER reject_book_create BEFORE INSERT ON books
                    WHEN NEW.title = 'reject'
                    BEGIN SELECT RAISE(ABORT, 'forced'); END;
                """)
                conn.execute("""
                    CREATE TRIGGER reject_book_update BEFORE UPDATE ON books
                    WHEN NEW.title = 'reject'
                    BEGIN SELECT RAISE(ABORT, 'forced'); END;
                """)

            failed_create = await client.post(
                "/api/books", json={"title": "reject", "cover": cover(b"cover")}
            )
            assert failed_create.status_code == 409
            assert not list(covers.iterdir())
            assert (await client.get("/api/books")).json() == []

            created = await client.post(
                "/api/books",
                json={
                    "title": "Original title",
                    "description": "Legacy description",
                    "rules_markdown": "Original rules",
                    "cover": cover(b"old cover"),
                },
            )
            book_id = identifier(created)
            old_cover = next(covers.iterdir())
            url = f"/api/books/{book_id}"
            failed_edit = await client.patch(
                url,
                json={"title": "reject", "rules_markdown": "New rules", "cover": cover(b"new")},
            )
            assert failed_edit.status_code == 409
            assert obj(await client.get(url)) == obj(created)
            assert list(covers.iterdir()) == [old_cover]
            assert (await client.get(f"{url}/cover")).content == b"old cover"

            invalid = await client.patch(
                url,
                json={"title": "not saved", "cover": {"media_type": "image/png", "data": "!"}},
            )
            assert invalid.status_code == 400
            assert obj(await client.get(url)) == obj(created)

            updated = obj(
                await client.patch(
                    url,
                    json={
                        "title": "New title",
                        "rules_markdown": "New rules",
                        "cover": cover(b"new cover"),
                    },
                )
            )
            assert updated["title"] == "New title"
            assert updated["rules_markdown"] == "New rules"
            assert updated["description"] == "Legacy description"
            assert not old_cover.exists()
            assert (await client.get(f"{url}/cover")).content == b"new cover"

            unchanged_cover = obj(await client.patch(url, json={"rules_markdown": ""}))
            assert unchanged_cover["cover_path"] == updated["cover_path"]
            removed = obj(await client.patch(url, json={"cover": None, "title": "No cover"}))
            assert removed["title"] == "No cover"
            assert removed["cover_path"] == ""
            assert removed["description"] == "Legacy description"
            assert not list(covers.iterdir())

    asyncio.run(scenario())
