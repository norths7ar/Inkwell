"""Tests for universal model discovery parsing and refreshable models.dev catalog cache."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import httpx
import pytest

from backend.llm._json import JsonObject
from backend.llm.catalog import MODELS_DEV_API_URL, ModelCatalogCache
from backend.llm.client import LLMClient
from backend.llm.types import EndpointConfig, WireProtocol
from tests.test_api import identifier, workspace


def _sample_models_dev(context: int = 200000, output: int = 64000) -> JsonObject:
    def model(name: str, context: int, output: int, npm: str = "") -> JsonObject:
        item: JsonObject = {"id": name, "limit": {"context": context, "output": output}}
        if npm:
            item["provider"] = {"npm": npm}
        return item

    return {
        "opencode": {
            "npm": "@ai-sdk/openai-compatible",
            "models": {
                "claude-sonnet-4-5": model(
                    "claude-sonnet-4-5", context, output, "@ai-sdk/anthropic"
                ),
                "gpt-5": model("gpt-5", 400000, 128000, "@ai-sdk/openai"),
            },
        },
        "anthropic": {
            "npm": "@ai-sdk/anthropic",
            "models": {"claude-sonnet-4-5": model("claude-sonnet-4-5", context, output)},
        },
        "provider-a": {"models": {"shared-model": model("shared-model", 128000, 16384)}},
        "provider-b": {"models": {"shared-model": model("shared-model", 256000, 16384)}},
    }


@pytest.mark.anyio
async def test_universal_discovery_extracts_limits_protocol_and_flags_non_chat() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/models")
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "whisper-1",
                        "owned_by": "openai",
                    },
                    {
                        "id": "openrouter-model",
                        "name": "OpenRouter Model",
                        "context_length": 256000,
                        "top_provider": {"max_completion_tokens": 32768},
                    },
                    {
                        "id": "opencode-model",
                        "displayName": "OpenCode Model",
                        "api": "openai-responses",
                        "limit": {"context": 1000000, "output": 65536},
                    },
                    {
                        "id": "text-embedding-3-large",
                        "owned_by": "openai",
                    },
                ]
            },
        )

    endpoint = EndpointConfig(
        base_url="https://example.test/v1",
        default_protocol=WireProtocol.OPENAI_CHAT,
        api_key="test-key",
    )
    async with LLMClient(transport=httpx.MockTransport(handler)) as client:
        models = await client.list_models(endpoint)

    assert [m.model_id for m in models] == [
        "openrouter-model",
        "opencode-model",
        "whisper-1",
        "text-embedding-3-large",
    ]
    assert models[0].supported is True
    assert models[0].context_window == 256000
    assert models[0].max_output_tokens == 32768
    assert models[0].recommended_protocol is None
    assert models[1].context_window == 1000000
    assert models[1].max_output_tokens == 65536
    assert models[1].recommended_protocol == WireProtocol.OPENAI_RESPONSES
    assert models[2].supported is False
    assert models[3].supported is False


@dataclass
class CatalogUpstream:
    context: int = 200000
    output: int = 64000
    server_context: int = 512000

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if str(request.url) == MODELS_DEV_API_URL:
            return httpx.Response(200, json=_sample_models_dev(self.context, self.output))
        assert request.url.path.endswith("/models")
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": "claude-sonnet-4-5"},
                    {
                        "id": "gpt-5",
                        "context_window": self.server_context,
                        "protocol": "openai-chat",
                    },
                ]
            },
        )


async def add_provider(client: httpx.AsyncClient) -> str:
    return identifier(
        await client.post(
            "/api/providers",
            json={
                "name": "OpenCode Zen",
                "preset": "opencode-zen",
                "base_url": "https://opencode.ai/zen/v1",
                "default_protocol": "openai-chat",
                "api_key": "sk-test",
            },
        )
    )


@pytest.mark.anyio
async def test_catalog_endpoints_and_discover_precedence() -> None:
    async with workspace(CatalogUpstream()) as (_, client, _):
        (await client.post("/api/model-catalog/refresh")).raise_for_status()
        # A custom gateway can safely inherit only the facts providers agree on.
        lookup = await client.get(
            "/api/model-catalog/lookup",
            params={
                "model_id": "shared-model",
                "preset": "custom",
                "default_protocol": "openai-chat",
            },
        )
        shared = lookup.raise_for_status().json()
        assert shared["context_window"] is None and shared["max_output_tokens"] == 16384
        assert shared["recommended_protocol"] is None

        # OpenCode Zen provider: direct provider match recommends anthropic-messages for claude.
        provider_id = await add_provider(client)
        discover_resp = await client.post("/api/provider-discovery", json={"id": provider_id})
        assert discover_resp.status_code == 200
        items = {item["model_id"]: item for item in discover_resp.json()}

        assert items["claude-sonnet-4-5"]["context_window"] == 200000
        assert items["claude-sonnet-4-5"]["max_output_tokens"] == 64000
        assert items["claude-sonnet-4-5"]["recommended_protocol"] == "anthropic-messages"

        # Server-disclosed context_window (512000) and protocol ("openai-chat") beat cache
        # (400000 / openai-responses); cache still fills missing max_output_tokens (128000).
        assert items["gpt-5"]["context_window"] == 512000
        assert items["gpt-5"]["max_output_tokens"] == 128000
        assert items["gpt-5"]["recommended_protocol"] == "openai-chat"

        imported = await client.post(
            f"/api/providers/{provider_id}/models",
            json={"model_id": "gpt-5", "protocol_override": items["gpt-5"]["recommended_protocol"]},
        )
        assert imported.status_code == 201
        await client.patch(
            f"/api/providers/{provider_id}", json={"default_protocol": "openai-responses"}
        )
        saved = await client.get(f"/api/models/{imported.json()['id']}")
        assert saved.json()["protocol_override"] == "openai-chat"


@pytest.mark.anyio
async def test_unsupported_disclosed_protocol_isolated_without_fallback(tmp_path: Path) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": "claude-sonnet-4-5", "protocol": "unsupported-wire"},
                    {"id": "valid", "protocol": "openai-chat"},
                    {"id": "audio", "api": "realtime", "type": "audio"},
                ]
            },
        )

    async with LLMClient(transport=httpx.MockTransport(handler)) as client:
        models = await client.list_models(
            EndpointConfig("https://mock.invalid/v1", WireProtocol.OPENAI_CHAT)
        )
    assert models[0].model_id == "valid" and models[0].supported
    assert all(not model.supported for model in models[1:])
    assert "unsupported-wire" in models[1].unsupported_reason
    assert "realtime" in models[2].unsupported_reason
    cache = ModelCatalogCache(tmp_path / "catalog.json")
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=_sample_models_dev()))
    ) as client:
        await cache.refresh(client)
    enriched = cache.enrich_discovered("opencode-zen", models)
    assert enriched[1].recommended_protocol is None
    assert not enriched[1].supported
    assert enriched[1].context_window is None


@pytest.mark.anyio
async def test_three_layer_auto_refresh_and_user_override_prompt_lifecycle() -> None:
    upstream = CatalogUpstream()
    async with workspace(upstream) as (_, client, _):
        assert (await client.post("/api/model-catalog/refresh")).status_code == 200
        provider_id = await add_provider(client)
        # Import catalog-backed model with no user overrides -> follows catalog automatically.
        claude_id = (
            await client.post(
                f"/api/providers/{provider_id}/models",
                json={"model_id": "claude-sonnet-4-5"},
            )
        ).json()["id"]
        claude = (await client.get(f"/api/models/{claude_id}")).json()
        assert claude["context_window"] is None
        assert claude["effective_context_window"] == 200000
        assert claude["effective_protocol"] == "anthropic-messages"
        assert claude["pending_changes"] == []

        inherited = (
            await client.patch(
                f"/api/models/{claude_id}",
                json={"protocol_mode": "inherit", "protocol_override": None},
            )
        ).json()
        assert inherited["effective_protocol"] == "openai-chat"
        await client.patch(
            f"/api/providers/{provider_id}", json={"default_protocol": "openai-responses"}
        )
        inherited = (await client.get(f"/api/models/{claude_id}")).json()
        assert inherited["effective_protocol"] == "openai-responses"
        automatic = (
            await client.patch(f"/api/models/{claude_id}", json={"protocol_mode": "auto"})
        ).json()
        assert automatic["effective_protocol"] == "anthropic-messages"

        custom_provider = (
            await client.post(
                "/api/providers",
                json={"name": "Gateway", "preset": "custom", "base_url": "https://mock.invalid/v1"},
            )
        ).json()["id"]
        imported = (
            await client.post(
                f"/api/providers/{custom_provider}/models",
                json={"model_id": "claude-sonnet-4-5", "protocol_mode": "auto"},
            )
        ).json()
        assert imported["effective_context_window"] == 200000
        assert imported["effective_max_output_tokens"] == 64000
        assert imported["effective_protocol"] == "openai-chat"

        # Catalog refresh automatically updates non-overridden fields.
        upstream.context = 400000
        upstream.output = 128000
        assert (await client.post("/api/model-catalog/refresh")).status_code == 200
        claude = (await client.get(f"/api/models/{claude_id}")).json()
        assert claude["effective_context_window"] == 400000
        assert claude["effective_max_output_tokens"] == 128000
        assert claude["pending_changes"] == []

        # Server facts beat the catalog and update only when explicitly saved.
        gpt_id = (
            await client.post(
                f"/api/providers/{provider_id}/models",
                json={
                    "model_id": "gpt-5",
                    "discovered_context_window": 512000,
                    "discovered_protocol": "openai-chat",
                },
            )
        ).json()["id"]
        gpt = (await client.get(f"/api/models/{gpt_id}")).json()
        assert gpt["effective_context_window"] == 512000
        assert gpt["effective_protocol"] == "openai-chat"

        upstream.server_context = 1000000
        discovery = await client.post("/api/provider-discovery", json={"id": provider_id})
        discovery.raise_for_status()
        refreshed = next(item for item in discovery.json() if item["model_id"] == "gpt-5")
        assert (await client.get(f"/api/models/{gpt_id}")).json()[
            "effective_context_window"
        ] == 512000
        (
            await client.post(
                "/api/model-configuration",
                json={
                    "models": [
                        {
                            "id": gpt_id,
                            "provider_id": provider_id,
                            "model_id": "gpt-5",
                            "discovered_context_window": refreshed["server_context_window"],
                        }
                    ]
                },
            )
        ).raise_for_status()
        gpt = (await client.get(f"/api/models/{gpt_id}")).json()
        assert gpt["effective_context_window"] == 1000000
        assert gpt["pending_changes"] == []

        # User manually overrides context_window -> current upstream (400000) is acked, no prompt.
        patched = (
            await client.patch(
                f"/api/models/{claude_id}",
                json={"context_window": 100000},
            )
        ).json()
        assert patched["effective_context_window"] == 100000
        assert patched["pending_changes"] == []

        # Upstream changes to 500000 -> user override preserved, single pending change surfaced.
        upstream.context = 500000
        assert (await client.post("/api/model-catalog/refresh")).status_code == 200
        claude = (await client.get(f"/api/models/{claude_id}")).json()
        assert claude["effective_context_window"] == 100000
        assert claude["pending_changes"] == [
            {
                "field": "context_window",
                "user_value": 100000,
                "upstream_value": 500000,
                "upstream_source": "catalog",
            }
        ]

        # User chooses "keep" -> prompt dismissed until upstream changes again.
        renamed = (
            await client.patch(f"/api/models/{claude_id}", json={"display_name": "Writing model"})
        ).json()
        assert renamed["pending_changes"] == claude["pending_changes"]
        keep = {
            "field": "context_window",
            "action": "keep",
            "expected_user_value": 100000,
            "expected_upstream_value": 500000,
            "expected_upstream_source": "catalog",
        }
        resolve = f"/api/models/{claude_id}/resolve-change"
        kept = (await client.post(resolve, json=keep)).json()
        assert kept["effective_context_window"] == 100000
        assert kept["pending_changes"] == []
        assert (await client.get(f"/api/models/{claude_id}")).json()["pending_changes"] == []

        # Upstream changes again to 1000000 -> prompts again; user chooses "accept" -> follows catalog.
        upstream.context = 1000000
        assert (await client.post("/api/model-catalog/refresh")).status_code == 200
        claude = (await client.get(f"/api/models/{claude_id}")).json()
        assert len(claude["pending_changes"]) == 1
        assert claude["pending_changes"][0]["upstream_value"] == 1000000
        stale = await client.post(resolve, json=keep)
        assert stale.status_code == 409
        current = (await client.get(f"/api/models/{claude_id}")).json()
        assert current["pending_changes"] == claude["pending_changes"]

        accepted = (
            await client.post(
                resolve, json={**keep, "action": "accept", "expected_upstream_value": 1000000}
            )
        ).json()
        assert accepted["context_window"] is None
        assert accepted["effective_context_window"] == 1000000
        assert accepted["pending_changes"] == []
