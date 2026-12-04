"""Provider API key previews through the settings endpoints."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx
import pytest
from pydantic import JsonValue, TypeAdapter

from backend.config import load_config
from backend.crypto import create_cipher
from backend.storage.db import Database
from backend.storage.repos import config
from tests.test_api import identifier, obj, workspace


def no_upstream(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"Unexpected upstream request: {request.url}")


@pytest.fixture
def data_dir() -> Iterator[Path]:
    root = Path(__file__).resolve().parents[1] / ".tmp" / "20261204-provider-preview"
    root.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=root, prefix="20261204-api-") as directory:
        yield Path(directory)


@pytest.mark.parametrize(
    ("api_key", "configured", "preview"),
    [
        pytest.param("", False, "", id="empty"),
        pytest.param(" \t ", True, "", id="whitespace"),
        pytest.param("short", True, "••••", id="short"),
        pytest.param("abcxyz", True, "ab••••yz", id="medium-min"),
        pytest.param("abcdefghij", True, "ab••••ij", id="medium-max"),
        pytest.param("  abcdefghijk  ", True, "abcde••••hijk", id="long-trimmed"),
    ],
)
def test_create_provider_masks_api_key(api_key: str, configured: bool, preview: str) -> None:
    async def scenario() -> None:
        async with workspace(no_upstream) as (_, client, _):
            response = await client.post(
                "/api/providers", json={"base_url": "https://mock.invalid/v1", "api_key": api_key}
            )
            assert response.status_code == 201
            view = obj(response)
            assert view["api_key_configured"] is configured
            assert view["api_key_preview"] == preview
            if api_key.strip():
                assert api_key.strip() not in response.text

    asyncio.run(scenario())


def test_provider_preview_follows_key_edits_without_returning_credentials(data_dir: Path) -> None:
    async def scenario() -> None:
        original_key = "original-provider-key"
        new_key = "rotated-provider-key"
        private_header = "secret-header-value"
        settings = load_config(data_dir=data_dir)
        db = Database(settings.db_path)
        cipher = create_cipher(settings)
        async with workspace(no_upstream, data_dir=data_dir) as (_, client, _):
            created = await client.post(
                "/api/providers",
                json={
                    "base_url": "https://mock.invalid/v1",
                    "api_key": original_key,
                    "headers": {"X-Private": private_header},
                },
            )
            provider_id = identifier(created)
            detail_url = f"/api/providers/{provider_id}"

            async def assert_preview(
                mutation: httpx.Response, *, preview: str, expected_key: str
            ) -> None:
                view = obj(mutation)
                detail = await client.get(detail_url)
                assert obj(detail) == view
                listing = await client.get("/api/providers")
                listing.raise_for_status()
                assert TypeAdapter(list[dict[str, JsonValue]]).validate_json(listing.content) == [
                    view
                ]
                assert view["api_key_configured"] is bool(expected_key)
                assert view["api_key_preview"] == preview
                assert view["headers_configured"] is True
                assert {"api_key", "headers", "api_key_encrypted", "headers_encrypted"}.isdisjoint(
                    view
                )
                with db.transaction() as conn:
                    stored = config.get_provider(conn, provider_id)
                assert stored is not None
                assert cipher.decrypt(stored.api_key_encrypted) == expected_key
                for response in (mutation, detail, listing):
                    for secret in (
                        original_key,
                        new_key,
                        "X-Private",
                        private_header,
                        stored.api_key_encrypted,
                        stored.headers_encrypted,
                    ):
                        if secret:
                            assert secret not in response.text

            await assert_preview(created, preview="origi••••-key", expected_key=original_key)
            renamed = await client.patch(detail_url, json={"name": "Renamed"})
            assert obj(renamed)["name"] == "Renamed"
            await assert_preview(renamed, preview="origi••••-key", expected_key=original_key)
            rotated = await client.patch(detail_url, json={"api_key": new_key})
            await assert_preview(rotated, preview="rotat••••-key", expected_key=new_key)
            cleared = await client.patch(detail_url, json={"api_key": ""})
            await assert_preview(cleared, preview="", expected_key="")

    asyncio.run(scenario())


def test_provider_with_unreadable_key_reports_configured_without_preview(data_dir: Path) -> None:
    async def scenario() -> None:
        db = Database(load_config(data_dir=data_dir).db_path)
        async with workspace(no_upstream, data_dir=data_dir) as (_, client, _):
            provider_id = identifier(
                await client.post("/api/providers", json={"base_url": "https://mock.invalid/v1"})
            )
            unreadable = "not-a-decryptable-key"
            with db.transaction() as conn:
                config.update_provider(conn, provider_id, api_key_encrypted=unreadable)
            response = await client.get(f"/api/providers/{provider_id}")
            view = obj(response)
            assert view["api_key_configured"] is True
            assert view["api_key_preview"] == ""
            assert unreadable not in response.text

    asyncio.run(scenario())
