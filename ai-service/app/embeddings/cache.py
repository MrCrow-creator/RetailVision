import json
import sqlite3
from contextlib import closing

from ingestion.embeddings.models import same_vector, vector_values
from ingestion.openfoodfacts.storage import canonical, fingerprint


class QueryCache:
    def __init__(self, path):
        self.path = path

    def get(self, key, dimension):
        if not self.path.exists():
            return None
        with closing(sqlite3.connect(self.path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            row = db.execute(
                "SELECT vector_json,vector_sha256 FROM query_vectors WHERE cache_key=?", (key,)
            ).fetchone()
        if row is None:
            return None
        values = json.loads(row[0])
        vector_values(values, dimension)
        if fingerprint(values) != row[1]:
            raise ValueError("Query cache checksum mismatch")
        return values

    def save(self, entries):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("PRAGMA synchronous=FULL")
            db.execute("""CREATE TABLE IF NOT EXISTS query_vectors (
                cache_key TEXT PRIMARY KEY, vector_json TEXT NOT NULL,
                vector_sha256 TEXT NOT NULL)""")
            for key, vector in entries:
                row = db.execute(
                    "SELECT vector_json FROM query_vectors WHERE cache_key=?", (key,)
                ).fetchone()
                if row and not same_vector(json.loads(row[0]), vector):
                    raise ValueError("Conflicting query cache entry")
                db.execute(
                    "INSERT INTO query_vectors VALUES (?,?,?) ON CONFLICT DO NOTHING",
                    (key, canonical(vector), fingerprint(vector)),
                )
