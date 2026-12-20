"""Isolated HTTP backend for the frontend's creative workflow tests."""

import socket
import sys
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

import httpx
import uvicorn

from backend.api.app import create_app
from backend.config import AppConfig
from backend.llm.client import LLMClient
from tests.test_api import completion


class WorkflowServer(uvicorn.Server):
    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        await super().startup(sockets)
        if self.started:
            port = self.servers[0].sockets[0].getsockname()[1]
            print(f"http://127.0.0.1:{port}", flush=True)
            Thread(target=self.wait_for_parent, daemon=True).start()

    def wait_for_parent(self) -> None:
        sys.stdin.buffer.read()
        self.should_exit = True


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1] / ".tmp"
    root.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=root, prefix=f"{date.today():%Y%m%d}-writing-flow-") as directory:
        config = AppConfig(data_dir=Path(directory), host="127.0.0.1", port=0)
        transport = httpx.MockTransport(lambda _: completion("已收到摘录"))
        app = create_app(config, llm=LLMClient(transport=transport))
        WorkflowServer(uvicorn.Config(app, host=config.host, port=0, log_level="warning")).run()
