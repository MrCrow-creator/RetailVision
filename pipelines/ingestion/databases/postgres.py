from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from ..openfoodfacts.storage import digest
from ..retail.schema import KEYS
from .source import sql_rows

PRIMARY_KEYS = {
    **KEYS,
    "products": ("product_id",),
    "categories": ("category_id",),
    "brands": ("brand_id",),
    "product_categories": ("product_id", "category_id"),
    "product_brands": ("product_id", "brand_id"),
}
MIGRATION = Path(__file__).parent / "migrations/001_initial.sql"


def connect(settings):
    return psycopg.connect(
        settings.postgres_url.get_secret_value(),
        connect_timeout=settings.db_timeout_seconds,
        options=f"-c statement_timeout={settings.db_timeout_seconds * 1000}",
    )


def migrate(connection):
    connection.execute("SELECT pg_advisory_xact_lock(7520501)")
    connection.execute("CREATE SCHEMA IF NOT EXISTS retailvision")
    connection.execute("""CREATE TABLE IF NOT EXISTS retailvision.schema_migrations (
        version text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz DEFAULT now())""")
    existing = connection.execute(
        "SELECT sha256 FROM retailvision.schema_migrations WHERE version = '001'"
    ).fetchone()
    checksum = digest(MIGRATION)
    if existing:
        if existing[0] != checksum:
            raise ValueError("Applied PostgreSQL migration checksum changed")
        return
    connection.execute(MIGRATION.read_text(encoding="utf-8"))
    connection.execute(
        "INSERT INTO retailvision.schema_migrations VALUES ('001', %s, now())", (checksum,)
    )


def upsert(connection, table: str, records: list[dict]):
    if not records:
        return
    fields = list(records[0])
    keys = PRIMARY_KEYS[table]
    updates = [field for field in fields if field not in keys]
    conflict = (
        sql.SQL("DO UPDATE SET {} ").format(
            sql.SQL(",").join(
                sql.SQL("{} = EXCLUDED.{}").format(sql.Identifier(field), sql.Identifier(field))
                for field in updates
            )
        )
        if updates
        else sql.SQL("DO NOTHING")
    )
    query = sql.SQL("INSERT INTO retailvision.{} ({}) VALUES ({}) ON CONFLICT ({}) {}").format(
        sql.Identifier(table),
        sql.SQL(",").join(map(sql.Identifier, fields)),
        sql.SQL(",").join(sql.Placeholder() for _ in fields),
        sql.SQL(",").join(map(sql.Identifier, keys)),
        conflict,
    )
    with connection.cursor() as cursor:
        cursor.executemany(
            query,
            [
                tuple(Jsonb(row[f]) if isinstance(row[f], (dict, list)) else row[f] for f in fields)
                for row in records
            ],
        )


def json_value(value):
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, dict):
        return {k: json_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [json_value(v) for v in value]
    return value


def read_all(connection, expected):
    return {
        table: [
            record[0]
            for record in connection.execute(
                sql.SQL("SELECT to_jsonb(t) FROM retailvision.{} t").format(sql.Identifier(table))
            ).fetchall()
        ]
        for table in expected
    }


def verify(connection, snapshot, expected=None):
    expected = expected or sql_rows(snapshot)
    state = connection.execute("SELECT snapshot_id FROM retailvision.dataset_state").fetchall()
    if state != [(snapshot.snapshot_id,)]:
        raise ValueError("PostgreSQL dataset fingerprint mismatch")
    actual = read_all(connection, expected)
    for table, records in expected.items():

        def identity(row, keys=PRIMARY_KEYS[table]):
            return tuple(row[field] for field in keys)

        if sorted(actual[table], key=identity) != sorted(json_value(records), key=identity):
            raise ValueError(f"PostgreSQL content/count mismatch: {table}")
    constraints = connection.execute("""SELECT count(*) FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname='retailvision' AND c.contype='f' AND c.convalidated""").fetchone()[0]
    primary_keys = connection.execute(
        """SELECT count(*) FROM pg_constraint c
        JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=c.connamespace
        WHERE n.nspname='retailvision' AND c.contype='p' AND t.relname=ANY(%s)""",
        (list(expected),),
    ).fetchone()[0]
    if constraints != 15 or primary_keys != len(expected):
        raise ValueError("PostgreSQL primary/foreign key schema drift")
    return {
        "counts": {name: len(rows) for name, rows in actual.items()},
        "validated_foreign_keys": constraints,
        "validated_primary_keys": primary_keys,
        "content_matches_source": True,
    }, actual


def run(settings, snapshot, validate_only=False):
    expected = sql_rows(snapshot)
    with connect(settings) as connection:
        if not validate_only:
            migrate(connection)
            connection.execute("SELECT pg_advisory_xact_lock(7520501)")
            state = connection.execute(
                "SELECT snapshot_id FROM retailvision.dataset_state"
            ).fetchone()
            if state and state[0] != snapshot.snapshot_id:
                raise ValueError(
                    "Different PostgreSQL snapshot: use a separate database for a new dataset"
                )
            if not state:
                if any(read_all(connection, expected).values()):
                    raise ValueError(
                        "Refusing to adopt populated PostgreSQL tables without provenance"
                    )
                connection.execute(
                    "INSERT INTO retailvision.dataset_state(singleton,snapshot_id,metadata) "
                    "VALUES (true,%s,%s)",
                    (snapshot.snapshot_id, Jsonb(snapshot.metadata)),
                )
            for table, records in expected.items():
                upsert(connection, table, records)
        else:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        result, records = verify(connection, snapshot, expected)
        snapshot.unchanged()
    return result, records
