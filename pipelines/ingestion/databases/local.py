import os
import secrets
import subprocess
from urllib.parse import urlsplit, urlunsplit

from dotenv import dotenv_values, set_key

from ..openfoodfacts.config import ROOT


def start_local(postgres_port: int | None = None) -> None:
    """Create only an absent, Git-ignored local credential file; preserve existing .env."""
    path = ROOT / ".env.database"
    if not path.exists():
        password, graph_password, vector_key = (secrets.token_hex(24) for _ in range(3))
        values = {
            "POSTGRES_DB": "retailvision",
            "POSTGRES_USER": "retailvision",
            "POSTGRES_PASSWORD": password,
            "POSTGRES_PORT": "55432",
            "POSTGRES_URL": f"postgresql://retailvision:{password}@127.0.0.1:55432/retailvision",
            "NEO4J_URI": "bolt://127.0.0.1:7687",
            "NEO4J_USERNAME": "neo4j",
            "NEO4J_PASSWORD": graph_password,
            "NEO4J_DATABASE": "neo4j",
            "QDRANT_URL": "http://127.0.0.1:6333",
            "QDRANT_API_KEY": vector_key,
        }
        with path.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write("# Local database credentials. Git-ignored; never share this file.\n")
            stream.write("\n".join(f"{key}={value}" for key, value in values.items()) + "\n")
        if os.name != "nt":
            path.chmod(0o600)
    if postgres_port is not None:
        if not 1024 <= postgres_port <= 65535:
            raise ValueError("Invalid PostgreSQL host port")
        url = urlsplit(dotenv_values(path)["POSTGRES_URL"])
        if url.hostname not in {"localhost", "127.0.0.1"}:
            raise ValueError("Port override only supports local Docker connections")
        netloc = f"{url.netloc.rsplit('@', 1)[0]}@127.0.0.1:{postgres_port}"
        set_key(path, "POSTGRES_URL", urlunsplit(url._replace(netloc=netloc)))
        set_key(path, "POSTGRES_PORT", str(postgres_port))
    print("Starting isolated database services using .env.database (credentials hidden).")
    subprocess.run(
        [
            "docker",
            "compose",
            "--env-file",
            str(path),
            "-f",
            str(ROOT / "docker/compose.databases.yaml"),
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "240",
        ],
        cwd=ROOT,
        check=True,
    )
