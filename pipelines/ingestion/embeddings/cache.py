import json
import sqlite3

from ..openfoodfacts.storage import canonical, fingerprint, now
from .models import contract, vector_values


class Cache:
    """SQLite is a local job journal, not an additional application database."""

    def __init__(self, path, read_only=False):
        self.connection = None
        self.read_only = read_only
        if read_only and not path.exists():
            return
        if read_only:
            self.connection = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            self.connection = sqlite3.connect(path)
            self.connection.execute("PRAGMA journal_mode=WAL")
            self.connection.execute("PRAGMA synchronous=FULL")
            self.connection.execute("""CREATE TABLE IF NOT EXISTS embedding_jobs (
                cache_key TEXT PRIMARY KEY, contract_json TEXT NOT NULL,
                vector_json TEXT, vector_sha256 TEXT,
                status TEXT NOT NULL, error_code TEXT,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            )""")
            self.connection.commit()
        self.connection.row_factory = sqlite3.Row

    def close(self):
        if self.connection:
            self.connection.close()

    def get(self, job):
        expected = canonical(contract(job))
        row = (
            self.connection.execute(
                "SELECT * FROM embedding_jobs WHERE cache_key=?", (job["cache_key"],)
            ).fetchone()
            if self.connection
            else None
        )
        if not row:
            return None
        if row["contract_json"] != expected:
            raise ValueError("Embedding cache contract mismatch")
        values = None
        if row["vector_json"] is not None:
            values = json.loads(row["vector_json"])
            vector_values(values, job["dimension"])
            if fingerprint(values) != row["vector_sha256"]:
                raise ValueError(
                    "Embedding cache checksum mismatch; cached data was not regenerated"
                )
        return {"vector": values, "status": row["status"], "error_code": row["error_code"]}

    def save_vectors(self, jobs, vectors):
        if self.read_only:
            raise ValueError("Read-only embedding cache")
        # Commit every returned vector in one transaction BEFORE any Qdrant write.
        rows = []
        for job, values in zip(jobs, vectors, strict=True):
            values = vector_values(values, job["dimension"], normalize=True)
            previous = self.get(job)
            if previous and previous["vector"] is not None:
                raise ValueError("Refusing to overwrite an already cached embedding")
            rows.append(
                (
                    job["cache_key"],
                    canonical(contract(job)),
                    canonical(values),
                    fingerprint(values),
                    "generated",
                    None,
                    now(),
                    now(),
                )
            )
        with self.connection:
            self.connection.executemany(
                """INSERT INTO embedding_jobs VALUES (?,?,?,?,?,?,?,?)
                ON CONFLICT(cache_key) DO UPDATE SET vector_json=excluded.vector_json,
                vector_sha256=excluded.vector_sha256, status=excluded.status,
                error_code=NULL, updated_at=excluded.updated_at""",
                rows,
            )

    def status(self, jobs, status, error_code=None):
        if self.read_only:
            raise ValueError("Read-only embedding cache")
        with self.connection:
            for job in jobs:
                self.connection.execute(
                    """INSERT INTO embedding_jobs VALUES (?,?,NULL,NULL,?,?,?,?)
                    ON CONFLICT(cache_key) DO UPDATE SET status=excluded.status,
                    error_code=excluded.error_code, updated_at=excluded.updated_at""",
                    (job["cache_key"], canonical(contract(job)), status, error_code, now(), now()),
                )
