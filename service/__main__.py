from pathlib import Path

from local_service import Instance, Service

from backend.config import DEFAULT_PORT, AppConfig
lazy from backend.api.app import serve_backend


def run(instance: Instance) -> None:
    serve_backend(AppConfig(data_dir=instance.data_dir, host=instance.host, port=instance.port))


if __name__ == "__main__":
    raise SystemExit(
        Service(
            name="inkwell",
            root=Path(__file__).resolve().parents[1],
            port=DEFAULT_PORT,
            env_prefix="INKWELL",
            run=run,
        ).cli()
    )
