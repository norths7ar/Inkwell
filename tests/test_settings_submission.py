"""Applied settings are coherent; drafts and discovery have no production side effects."""

import asyncio

import httpx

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
from tests.test_chat_steer import HeldResponse
from tests.test_m2_sessions import objects


def no_upstream(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"Unexpected request: {request.url}")


def test_model_configuration_is_atomic_and_keeps_client_created_ids() -> None:
    async def scenario() -> None:
        async with workspace(no_upstream) as (_, client, _):
            provider = identifier(
                await client.post("/api/providers", json={"base_url": "https://mock.invalid/v1"})
            )
            model = identifier(
                await client.post(f"/api/providers/{provider}/models", json={"model_id": "old"})
            )
            (
                await client.post("/api/model-configuration", json={"default_model_id": model})
            ).raise_for_status()
            provider_changes: list[dict[str, str | bool]] = [{"id": provider, "enabled": False}]
            body = {
                "providers": provider_changes,
                "default_model_id": model,
                "background_model_id": None,
            }
            rejected = await client.post("/api/model-configuration", json=body)
            assert rejected.status_code == 422
            assert "主写作模型" in rejected.text
            assert obj(await client.get(f"/api/providers/{provider}"))["enabled"] is True

            provider_changes.append(
                {"id": "new-provider", "name": "New", "base_url": "https://new.invalid/v1"}
            )
            # The replacement and disabling the old provider become visible together.
            saved = obj(
                await client.post(
                    "/api/model-configuration",
                    json=body
                    | {
                        "models": [
                            {
                                "id": "new-model",
                                "provider_id": "new-provider",
                                "model_id": "new",
                            }
                        ],
                        "default_model_id": "new-model",
                    },
                )
            )
            assert saved["settings"] == {
                "default_model_id": "new-model",
                "background_model_id": None,
                "global_rules_markdown": "",
            }
            assert obj(await client.get(f"/api/providers/{provider}"))["enabled"] is False
            assert obj(await client.get("/api/models/new-model"))["provider_id"] == "new-provider"

            # An unrelated edit must not write a stale default or unrelated connection fields.
            saved = obj(
                await client.post(
                    "/api/model-configuration",
                    json={"providers": [{"id": "new-provider", "name": "Renamed"}]},
                )
            )
            assert saved["settings"] == {
                "default_model_id": "new-model",
                "background_model_id": None,
                "global_rules_markdown": "",
            }
            assert (
                obj(await client.get("/api/providers/new-provider"))["base_url"]
                == "https://new.invalid/v1"
            )

            rejected = await client.post(
                "/api/model-configuration",
                json={
                    "deleted_provider_ids": ["new-provider"],
                    "default_model_id": "new-model",
                    "background_model_id": None,
                },
            )
            assert rejected.status_code == 422
            assert (await client.get("/api/models/new-model")).status_code == 200

    asyncio.run(scenario())


def test_discovery_and_saved_custom_endpoint_use_the_same_explicit_blank_discovery_url() -> None:
    async def scenario() -> None:
        observed: list[str] = []

        def upstream(request: httpx.Request) -> httpx.Response:
            observed.append(str(request.url))
            return httpx.Response(200, json={"data": [{"id": "model"}]})

        async with workspace(upstream) as (_, client, _):
            draft = {
                "id": "proxy",
                "name": "Proxy",
                "preset": "openai",
                "base_url": "https://proxy.invalid/v1",
                "discovery_url": "",
                "default_protocol": "openai-chat",
            }
            (await client.post("/api/provider-discovery", json=draft)).raise_for_status()
            (
                await client.post("/api/model-configuration", json={"providers": [draft]})
            ).raise_for_status()
            (await client.post("/api/provider-discovery", json={"id": "proxy"})).raise_for_status()
            assert observed == ["https://proxy.invalid/v1/models"] * 2

    asyncio.run(scenario())


def test_draft_discovery_uses_edited_connection_and_preserves_stored_credentials() -> None:
    async def scenario() -> None:
        def upstream(request: httpx.Request) -> httpx.Response:
            assert str(request.url) == "https://new.invalid/v1/models"
            assert request.headers["authorization"] == "Bearer saved-secret"
            assert request.headers["x-private"] == "saved-header"
            return httpx.Response(200, json={"data": [{"id": "discovered"}]})

        async with workspace(upstream) as (_, client, _):
            provider = identifier(
                await client.post(
                    "/api/providers",
                    json={
                        "base_url": "https://old.invalid/v1",
                        "api_key": "saved-secret",
                        "headers": {"X-Private": "saved-header"},
                    },
                )
            )
            before = obj(await client.get(f"/api/providers/{provider}"))
            discovered = objects(
                await client.post(
                    "/api/provider-discovery",
                    json={"id": provider, "base_url": "https://new.invalid/v1"},
                )
            )
            assert discovered[0]["model_id"] == "discovered"
            assert obj(await client.get(f"/api/providers/{provider}")) == before
            assert objects(await client.get("/api/models")) == []
            saved = obj(
                await client.post(
                    "/api/model-configuration",
                    json={
                        "providers": [{"id": provider, "name": "Renamed"}],
                        "default_model_id": None,
                        "background_model_id": None,
                    },
                )
            )
            assert "saved-secret" not in str(saved)
            assert "saved-header" not in str(saved)
            await client.post(
                "/api/provider-discovery",
                json={"id": provider, "base_url": "https://new.invalid/v1"},
            )

    asyncio.run(scenario())


def test_editing_an_unrelated_model_field_does_not_acknowledge_upstream_changes() -> None:
    async def scenario() -> None:
        async with workspace(no_upstream) as (_, client, _):
            provider = identifier(
                await client.post("/api/providers", json={"base_url": "https://mock.invalid/v1"})
            )
            model = identifier(
                await client.post(
                    f"/api/providers/{provider}/models",
                    json={"model_id": "model", "context_window": 64000},
                )
            )
            draft = {
                "id": model,
                "provider_id": provider,
                "model_id": "model",
                "context_window": 64000,
                "discovered_context_window": 128000,
                "display_name": "Renamed",
            }
            result = await client.post(
                "/api/model-configuration",
                json={"models": [draft], "default_model_id": None, "background_model_id": None},
            )
            result.raise_for_status()
            stored = obj(await client.get(f"/api/models/{model}"))
            assert stored["effective_context_window"] == 64000
            assert stored["pending_changes"] == [
                {
                    "field": "context_window",
                    "user_value": 64000,
                    "upstream_value": 128000,
                    "upstream_source": "server",
                }
            ]

    asyncio.run(scenario())


def test_running_agent_keeps_applied_rules_and_never_injects_book_description() -> None:
    async def scenario() -> None:
        release = asyncio.Event()
        requests: list[str] = []

        def upstream(request: httpx.Request) -> httpx.Response:
            requests.append(request.content.decode())
            if len(requests) == 1:
                return httpx.Response(
                    200, stream=HeldResponse(release, tool_call("list_chapters", {}).content)
                )
            return completion()

        async with workspace(upstream) as (app, client, _):
            book, model, session = await configure(client)
            await client.patch(f"/api/sessions/{session}", json={"title": "Rules snapshot"})
            await client.patch(
                f"/api/books/{book}",
                json={"description": "PRIVATE_DESCRIPTION", "rules_markdown": "OLD_BOOK_RULE"},
            )
            await client.patch("/api/settings", json={"global_rules_markdown": "OLD_GLOBAL_RULE"})
            await client.put("/api/settings/prompts/write", json={"markdown": "OLD_MODE_RULE"})
            async with sse(app) as stream:
                run = identifier(
                    await client.post(
                        f"/api/sessions/{session}/runs", json={"text": "Go", "model_id": model}
                    )
                )
                while (await next_event(stream))[1] != "text_delta":
                    pass
                await client.patch(
                    "/api/settings", json={"global_rules_markdown": "NEW_GLOBAL_RULE"}
                )
                await client.put("/api/settings/prompts/write", json={"markdown": "NEW_MODE_RULE"})
                await client.patch(f"/api/books/{book}", json={"rules_markdown": "NEW_BOOK_RULE"})
                release.set()
                await terminal(client, run, "completed")
            assert len(requests) == 2
            for request in requests:
                assert "PRIVATE_DESCRIPTION" not in request
                for name in ("BOOK", "GLOBAL", "MODE"):
                    assert f"OLD_{name}_RULE" in request
                    assert f"NEW_{name}_RULE" not in request
            async with sse(app) as stream:
                run = identifier(
                    await client.post(
                        f"/api/sessions/{session}/runs", json={"text": "Again", "model_id": model}
                    )
                )
                await terminal(client, run, "completed")
            for name in ("BOOK", "GLOBAL", "MODE"):
                assert f"NEW_{name}_RULE" in requests[-1]

    asyncio.run(scenario())
