"""Stable single-process backend CLI."""

import argparse
from pathlib import Path

from backend.config import load_config
lazy from backend.api.app import serve_backend


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m backend")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve")
    serve.add_argument("--host")
    serve.add_argument("--port", type=int)
    serve.add_argument("--data-dir", type=Path)
    options = parser.parse_args()
    config = load_config(data_dir=options.data_dir, host=options.host, port=options.port)

    serve_backend(config)


if __name__ == "__main__":
    main()
