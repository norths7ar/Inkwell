"""Explicit reference snapshots across chat, history operations, and compaction."""

import asyncio
from uuid import uuid4

import httpx
from pydantic import JsonValue, TypeAdapter

from tests.test_api import completion, configure, identifier, obj, terminal, tool_call, workspace
from tests.test_m2_sessions import objects


def test_document_identity_is_persisted_without_injecting_body() -> None:
    async def scenario() -> None:
        requests: list[str] = []

        def upstream(request: httpx.Request) -> httpx.Response:
            requests.append(request.content.decode())
            return completion()

        async with workspace(upstream) as (_, client, _):
            book, model, session = await configure(client)
            await client.patch(f"/api/sessions/{session}", json={"title": "References"})
            chapter = identifier(
                await client.post(
                    f"/api/books/{book}/chapters",
                    json={"title": "chapter-anchor", "content": "chapter-body-not-injected"},
                )
            )
            entry = identifier(
                await client.post(
                    f"/api/books/{book}/entries",
                    json={
                        "kind": "outline",
                        "title": "entry-anchor",
                        "content": "entry-body-not-injected",
                    },
                )
            )
            references = [
                {"target_type": "chapter", "target_id": chapter},
                {"target_type": "entry", "target_id": entry},
            ]
            message_id = str(uuid4())
            body = {
                "text": "First",
                "model_id": model,
                "message_id": message_id,
                "references": references,
            }
            url = f"/api/sessions/{session}/runs"
            assert (
                await client.post(url, json=body | {"current_focus": references[0]})
            ).status_code == 422
            run = identifier(await client.post(url, json=body))
            assert identifier(await client.post(url, json=body)) == run
            assert (await client.post(url, json=body | {"text": "Different"})).status_code == 409
            await terminal(client, run, "completed")
            # Reopening a later turn gets the original identity from history, not current UI state.
            next_run = identifier(await client.post(url, json={"text": "Later", "model_id": model}))
            await terminal(client, next_run, "completed")
            assert len(requests) == 2
            for request in requests:
                assert chapter in request and "chapter-anchor" in request
                assert entry in request and "entry-anchor" in request
                assert "body-not-injected" not in request
            messages = objects(await client.get(f"/api/sessions/{session}/messages"))
            assert messages[0]["id"] == message_id
            assert isinstance(blocks := messages[0]["blocks_json"], str)
            assert TypeAdapter(list[dict[str, JsonValue]]).validate_json(blocks) == [
                {"type": "text", "text": "First"},
                {"type": "reference", "title": "chapter-anchor", **references[0]},
                {"type": "reference", "title": "entry-anchor", **references[1]},
            ]
            assert isinstance(later_blocks := messages[2]["blocks_json"], str)
            assert TypeAdapter(list[dict[str, JsonValue]]).validate_json(later_blocks) == [
                {"type": "text", "text": "Later"}
            ]

    asyncio.run(scenario())


def test_excerpt_snapshots_survive_answer_fork_compaction_and_rollback() -> None:
    async def scenario() -> None:
        requests: list[str] = []
        snapshot = "  unsaved snapshot\n\n" + "甲" * 12001 + "\n"

        def upstream(request: httpx.Request) -> httpx.Response:
            body = request.content.decode()
            requests.append(body)
            if len(requests) == 1:
                return tool_call("ask_user", {"question": "Continue?"})
            if "你负责压缩小说写作会话" in body:
                return completion(
                    '{"objective":"Continue","facts":[],"decisions":[],'
                    '"open_questions":[],"next_steps":[]}'
                )
            return completion()

        async with workspace(upstream) as (_, client, _):
            book, model, session = await configure(client)
            await client.patch(f"/api/sessions/{session}", json={"title": "Selection"})
            (
                await client.post("/api/model-configuration", json={"default_model_id": model})
            ).raise_for_status()
            chapter = identifier(
                await client.post(
                    f"/api/books/{book}/chapters",
                    json={"title": "Source", "content": "server-body-not-injected"},
                )
            )
            hidden = identifier(
                await client.post(
                    f"/api/books/{book}/entries",
                    json={"title": "Hidden", "kind": "note", "visibility": "global"},
                )
            )
            other = identifier(await client.post("/api/books", json={"title": "Other"}))
            foreign = identifier(
                await client.post(f"/api/books/{other}/chapters", json={"title": "Other"})
            )
            url = f"/api/sessions/{session}/runs"
            base = {"target_type": "chapter", "target_id": chapter}
            for kind, target, expected in (("entry", hidden, 403), ("chapter", foreign, 404)):
                denied = await client.post(
                    url,
                    json={
                        "text": "Selection",
                        "model_id": model,
                        "references": [
                            {"target_type": kind, "target_id": target, "selected_text": "secret"}
                        ],
                    },
                )
                assert denied.status_code == expected
                assert "secret" not in denied.text
            for extra in (
                {"selected_text": ""},
                {"selected_text": "x", "start_line": 0},
                {"selected_text": "x", "start_line": 4, "end_line": 3},
                {"end_line": 3},
            ):
                assert (
                    await client.post(
                        url, json={"text": "Bad", "model_id": model, "references": [base | extra]}
                    )
                ).status_code == 422
            assert not requests
            references = [base | {"selected_text": snapshot, "start_line": 2, "end_line": 4}]
            run = identifier(
                await client.post(
                    url, json={"text": "Revise", "model_id": model, "references": references}
                )
            )
            await terminal(client, run, "waiting_user")
            answer_ref = base | {"selected_text": "answer excerpt"}
            answer_body = {
                "text": "Yes",
                "message_id": str(uuid4()),
                "references": [answer_ref],
            }
            answer_url = f"/api/runs/{run}/answer"
            resumed = identifier(await client.post(answer_url, json=answer_body))
            await terminal(client, resumed, "completed")
            assert identifier(await client.post(answer_url, json=answer_body)) == resumed
            for request in requests:
                assert "unsaved snapshot" in request and "甲" * 12001 in request
                assert "2–4" in request and chapter in request
                assert "server-body-not-injected" not in request
            assert "answer excerpt" in requests[-1]
            messages_url = f"/api/sessions/{session}/messages"
            messages = objects(await client.get(messages_url))
            users = [item for item in messages if item["role"] == "user"]
            assertion = [{"title": "Source", **references[0]}]
            assert len(users) == 2
            for message, expected in zip(
                users,
                [assertion[0], {"title": "Source", **answer_ref}],
                strict=True,
            ):
                assert isinstance(raw := message["blocks_json"], str)
                _, reference = TypeAdapter(list[dict[str, JsonValue]]).validate_json(raw)
                assert reference == {"type": "reference", **expected}
            branch_id = identifier(
                await client.post(
                    f"/api/sessions/{session}/fork", json={"message_id": messages[-1]["id"]}
                )
            )
            branch = objects(await client.get(f"/api/sessions/{branch_id}/messages"))
            assert [row["blocks_json"] for row in branch] == [
                row["blocks_json"] for row in messages
            ]
            compacted = await client.post(
                f"/api/sessions/{session}/compact", json={"keep_recent_turns": 1}
            )
            assert compacted.is_success, compacted.text
            compact_request = TypeAdapter(dict[str, JsonValue]).validate_json(requests[-1])
            assert isinstance(prompt := compact_request["messages"], list)
            assert isinstance(prompt_user := prompt[-1], dict)
            assert isinstance(prompt_text := prompt_user["content"], str)
            transcript = prompt_text.split("新增会话资料：\n", 1)[1]
            entry = TypeAdapter(dict[str, JsonValue]).validate_json(transcript.splitlines()[0])
            assert isinstance(archived := entry["blocks_json"], str)
            assert TypeAdapter(list[dict[str, JsonValue]]).validate_json(archived)[1] == {
                "type": "reference",
                **assertion[0],
            }
            assert objects(await client.get(messages_url)) == messages
            rolled = obj(
                await client.post(
                    f"/api/sessions/{session}/rollback", json={"message_id": users[0]["id"]}
                )
            )
            assert rolled["user_text"] == "Revise"
            assert rolled["references"] == assertion
            assert objects(await client.get(messages_url)) == []

    asyncio.run(scenario())
