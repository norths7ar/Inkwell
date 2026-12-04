"""Run references and reasoning telemetry through real ASGI routes."""

import asyncio
import json
from collections.abc import AsyncIterator

import httpx
from pydantic import JsonValue, TypeAdapter

from tests.test_api import (
    configure,
    identifier,
    next_event,
    sse,
    terminal,
    tool_call,
    workspace,
)


class ReasoningStream(httpx.AsyncByteStream):
    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield b'data: {"choices":[{"delta":{"reasoning_content":"consider"}}]}\n\n'
        await asyncio.sleep(0.025)
        yield b'data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'


def test_references_reasoning_timing_and_waiting_answer() -> None:
    async def scenario() -> None:
        requests: list[dict[str, JsonValue]] = []

        def upstream(request: httpx.Request) -> httpx.Response:
            requests.append(TypeAdapter(dict[str, JsonValue]).validate_json(request.content))
            if len(requests) == 1:
                return tool_call("ask_user", {"question": "Continue?", "options": ["Yes"]})
            return httpx.Response(200, stream=ReasoningStream())

        async with workspace(upstream) as (app, client, _):
            book, model, session = await configure(client)
            chapter = identifier(
                await client.post(
                    f"/api/books/{book}/chapters",
                    json={
                        "title": "Referenced chapter",
                        "content": "chapter-reference-text",
                    },
                )
            )
            entry = identifier(
                await client.post(
                    f"/api/books/{book}/entries",
                    json={
                        "title": "Hidden",
                        "kind": "note",
                        "visibility": "global",
                        "content": "hidden-secret",
                    },
                )
            )
            run = identifier(
                await client.post(
                    f"/api/sessions/{session}/runs",
                    json={
                        "text": "Read this",
                        "model_id": model,
                        "reasoning_effort": "high",
                        "references": [{"target_type": "chapter", "target_id": chapter}],
                    },
                )
            )
            await terminal(client, run, "waiting_user")
            assert requests[0]["reasoning_effort"] == "high"
            async with sse(app) as stream:
                resumed = identifier(
                    await client.post(f"/api/runs/{run}/answer", json={"text": "Yes"})
                )
                completed = await terminal(client, resumed, "completed")
                duration = completed["reasoning_duration_ms"]
                assert isinstance(duration, int) and duration >= 15
                assert completed["reasoning_effort"] == "high"
                assert requests[1]["reasoning_effort"] == "high"
                saw_timing = False
                while True:
                    _, name, event = await next_event(stream)
                    if name == "reasoning_completed":
                        saw_timing = True
                        assert event["run_id"] == resumed
                        assert event["book_id"] == book and event["session_id"] == session
                        assert event["duration_ms"] == duration
                    if name == "run_done":
                        assert event["reasoning_duration_ms"] == duration
                        break
                assert saw_timing
            messages = (await client.get(f"/api/sessions/{session}/messages")).text
            assert "duration_ms" in messages
            await client.patch(f"/api/sessions/{session}", json={"visibility_scope": "global"})
            allowed = identifier(
                await client.post(
                    f"/api/sessions/{session}/runs",
                    json={
                        "text": "Read hidden",
                        "model_id": model,
                        "reasoning_effort": "low",
                        "references": [{"target_type": "entry", "target_id": entry}],
                    },
                )
            )
            await terminal(client, allowed, "completed")
            assert entry in json.dumps(requests[-1])
            assert "hidden-secret" not in json.dumps(requests[-1])
            assert (
                await client.patch(f"/api/sessions/{session}", json={"visibility_scope": "local"})
            ).status_code == 409

    asyncio.run(scenario())
