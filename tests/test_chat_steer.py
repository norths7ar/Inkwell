"""Steering acknowledgment, commit order, and terminal reconciliation over REST and SSE."""

import asyncio
from collections.abc import AsyncIterator
from uuid import uuid4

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
from tests.test_m2_sessions import objects


class HeldResponse(httpx.AsyncByteStream):
    def __init__(self, release: asyncio.Event, final: bytes) -> None:
        self.release = release
        self.final = final

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield b'data: {"choices":[{"delta":{"content":"Before steering"}}]}\n\n'
        await self.release.wait()
        yield self.final


def test_steer_commits_after_tool_results_and_before_the_next_model_request() -> None:
    async def scenario() -> None:
        release = asyncio.Event()
        requests: list[str] = []

        def upstream(request: httpx.Request) -> httpx.Response:
            requests.append(request.content.decode())
            if len(requests) == 1:
                return httpx.Response(
                    200,
                    stream=HeldResponse(release, tool_call("list_chapters", {}).content),
                )
            return completion("After steering")

        async with workspace(upstream) as (app, client, _):
            book, model, session = await configure(client)
            await client.patch(f"/api/sessions/{session}", json={"title": "Steer"})
            chapter = identifier(
                await client.post(f"/api/books/{book}/chapters", json={"title": "Steer source"})
            )
            first, second = str(uuid4()), str(uuid4())
            first_body = {
                "message_id": first,
                "text": "First direction",
                "references": [
                    {
                        "target_type": "chapter",
                        "target_id": chapter,
                        "selected_text": "Unsaved steer selection",
                        "start_line": 3,
                    }
                ],
            }
            second_body = {"message_id": second, "text": "Second direction"}
            async with sse(app) as stream:
                run = identifier(
                    await client.post(
                        f"/api/sessions/{session}/runs",
                        json={"text": "Initial prompt", "model_id": model},
                    )
                )
                while True:
                    _, name, payload = await next_event(stream)
                    if name == "text_delta":
                        assert payload["delta"] == "Before steering"
                        break
                url = f"/api/runs/{run}/steer"
                ack = {"run_id": run, "message_id": first, "status": "accepted"}
                assert obj(await client.post(url, json=first_body)) == ack
                assert obj(await client.post(url, json=first_body)) == ack
                assert (
                    await client.post(url, json=first_body | {"text": "Different"})
                ).status_code == 409
                assert obj(await client.post(url, json=second_body)) == ack | {"message_id": second}
                history_url = f"/api/sessions/{session}/messages"
                assert len(objects(await client.get(history_url))) == 1
                release.set()
                observed: list[str] = []
                consumed: list[object] = []
                while True:
                    _, name, payload = await next_event(stream)
                    observed.append(name)
                    if name == "steer_consumed":
                        consumed.append(payload["message_id"])
                        assert payload["seq"] == 3 + len(consumed)
                        assert payload["run_id"] == run
                        assert payload["session_id"] == session and payload["book_id"] == book
                    if name == "run_done":
                        assert payload["status"] == "completed"
                        break
                assert consumed == [first, second]
                assert observed.index("tool_result") < observed.index("steer_consumed")
                assert observed.index("steer_consumed") < observed.index("text_delta")
                assert "steer_discarded" not in observed
                assert obj(await client.post(url, json=first_body)) == ack | {"status": "consumed"}
                history = objects(await client.get(history_url))
                assert [item["role"] for item in history] == [
                    "user",
                    "assistant",
                    "tool",
                    "user",
                    "user",
                    "assistant",
                ]
                assert [item["id"] for item in history[3:5]] == [first, second]
                assert "Unsaved steer selection" in requests[1]
                assert requests[1].index("First direction") < requests[1].index("Second direction")
                assert "Unsaved steer selection" in str(history[3]["blocks_json"])

    asyncio.run(scenario())


def test_cancel_discards_accepted_but_unconsumed_steer() -> None:
    async def scenario() -> None:
        def upstream(_: httpx.Request) -> httpx.Response:
            return httpx.Response(200, stream=HeldResponse(asyncio.Event(), b""))

        async with workspace(upstream) as (app, client, _):
            book, model, session = await configure(client)
            await client.patch(f"/api/sessions/{session}", json={"title": "Steer"})
            message_id = str(uuid4())
            async with sse(app) as stream:
                run = identifier(
                    await client.post(
                        f"/api/sessions/{session}/runs",
                        json={"text": "Initial prompt", "model_id": model},
                    )
                )
                while (await next_event(stream))[1] != "text_delta":
                    pass
                url = f"/api/runs/{run}/steer"
                body = {"message_id": message_id, "text": "Change direction"}
                assert obj(await client.post(url, json=body))["status"] == "accepted"
                assert obj(await client.post(f"/api/runs/{run}/cancel"))["status"] == "cancelled"
                _, name, payload = await next_event(stream)
                assert name == "steer_discarded"
                assert payload == {
                    "book_id": book,
                    "session_id": session,
                    "run_id": run,
                    "message_id": message_id,
                    "reason": "cancelled",
                }
                assert (await next_event(stream))[1] == "run_done"
                await terminal(client, run, "cancelled")
                assert (await client.post(url, json=body)).status_code == 409
                history = objects(await client.get(f"/api/sessions/{session}/messages"))
                assert all(item["id"] != message_id for item in history)

    asyncio.run(scenario())


def test_rollback_to_steer_only_removes_proposals_after_its_boundary() -> None:
    async def scenario() -> None:
        release = asyncio.Event()
        requests = 0

        def upstream(_: httpx.Request) -> httpx.Response:
            nonlocal requests
            requests += 1
            if requests == 1:
                proposal = tool_call(
                    "propose_chapter_edit",
                    {"action": "create", "title": "Keep", "content": "Before steering"},
                )
                return httpx.Response(200, stream=HeldResponse(release, proposal.content))
            if requests == 2:
                return tool_call(
                    "propose_entry_edit",
                    {"action": "create", "title": "Remove", "content": "After steering"},
                )
            return completion()

        async with workspace(upstream) as (app, client, _):
            book, model, session = await configure(client)
            await client.patch(f"/api/sessions/{session}", json={"title": "Steer"})
            message_id = str(uuid4())
            async with sse(app) as stream:
                run = identifier(
                    await client.post(
                        f"/api/sessions/{session}/runs",
                        json={"text": "Initial prompt", "model_id": model},
                    )
                )
                while (await next_event(stream))[1] != "text_delta":
                    pass
                assert (
                    obj(
                        await client.post(
                            f"/api/runs/{run}/steer",
                            json={"message_id": message_id, "text": "Continue another way"},
                        )
                    )["status"]
                    == "accepted"
                )
                release.set()
                await terminal(client, run, "completed")
            pending_url = f"/api/books/{book}/pending-changes"
            assert sorted(
                str(item["title"]) for item in objects(await client.get(pending_url))
            ) == [
                "Keep",
                "Remove",
            ]
            summary_url = f"/api/sessions/{session}/pending-changes"
            summaries = objects(await client.get(summary_url))
            assert sorted(str(item["title"]) for item in summaries) == ["Keep", "Remove"]
            assert all(set(item) == {"id", "title", "status", "run_id"} for item in summaries)
            assert all(item["run_id"] == run and item["status"] == "pending" for item in summaries)
            other_session = identifier(await client.post(f"/api/books/{book}/sessions", json={}))
            assert objects(await client.get(f"/api/sessions/{other_session}/pending-changes")) == []
            result = obj(
                await client.post(
                    f"/api/sessions/{session}/rollback", json={"message_id": message_id}
                )
            )
            assert result["user_text"] == "Continue another way"
            assert result["deleted_runs"] == 0
            assert [item["title"] for item in objects(await client.get(pending_url))] == ["Keep"]
            assert [item["title"] for item in objects(await client.get(summary_url))] == ["Keep"]

    asyncio.run(scenario())
