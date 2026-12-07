"""Opt-in actual server verification; constraint probes are always rolled back."""

import os

import psycopg
import pytest
from neo4j import GraphDatabase
from neo4j.exceptions import ConstraintError

from ingestion.databases.config import DatabaseSettings
from ingestion.databases.pipeline import execute
from ingestion.databases.postgres import connect, verify
from ingestion.databases.source import load_snapshot
from ingestion.openfoodfacts.config import Settings

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.environ.get("RUN_DATABASE_TESTS") != "1",
        reason="Run npm run test:databases:live with local services started",
    ),
]


def test_actual_repeated_loading_and_all_store_parity():
    settings, data_dir = DatabaseSettings(), Settings().data_dir
    first = execute(settings, data_dir)
    second = execute(settings, data_dir)
    checked = execute(settings, data_dir, validate_only=True)
    assert first["services"] == second["services"] == checked["services"]
    assert first["source_checksums"] == second["source_checksums"] == checked["source_checksums"]
    assert (
        checked["services"]["postgresql"]["counts"]["products"]
        == checked["services"]["qdrant"]["points"]
    )
    assert checked["services"]["neo4j"]["postgresql_parity"]


@pytest.mark.parametrize(
    "statement,error",
    [
        ("UPDATE retailvision.inventory SET stock=-1", psycopg.errors.CheckViolation),
        (
            "UPDATE retailvision.inventory SET reorder_level=max_stock",
            psycopg.errors.CheckViolation,
        ),
        (
            "UPDATE retailvision.inventory SET store_id='STORE_DOES_NOT_EXIST'",
            psycopg.errors.ForeignKeyViolation,
        ),
        (
            "UPDATE retailvision.product_suppliers SET supplier_id='SUP_MISSING'",
            psycopg.errors.ForeignKeyViolation,
        ),
        (
            "UPDATE retailvision.product_promotions SET promotion_id='PROMO_MISSING'",
            psycopg.errors.ForeignKeyViolation,
        ),
        (
            "UPDATE retailvision.sales SET units_sold_7d=units_sold_30d+1",
            psycopg.errors.CheckViolation,
        ),
        ("UPDATE retailvision.promotions SET end_date=start_date", psycopg.errors.CheckViolation),
        (
            "INSERT INTO retailvision.stores SELECT * FROM retailvision.stores LIMIT 1",
            psycopg.errors.UniqueViolation,
        ),
    ],
)
def test_actual_sql_constraints_reject_invalid_operations(statement, error):
    with connect(DatabaseSettings()) as connection:
        with pytest.raises(error), connection.transaction(force_rollback=True):
            connection.execute(statement)


def test_actual_neo4j_uniqueness_constraint():
    settings = DatabaseSettings()
    with GraphDatabase.driver(
        settings.neo4j_uri,
        auth=(settings.neo4j_username, settings.neo4j_password.get_secret_value()),
    ) as driver:
        with driver.session(database=settings.neo4j_database) as session:
            key = session.run("MATCH (p:RVEntity:Product) RETURN p.key AS key LIMIT 1").single()[
                "key"
            ]
            tx = session.begin_transaction()
            try:
                with pytest.raises(ConstraintError):
                    tx.run("CREATE (:RVEntity {key:$key})", key=key).consume()
            finally:
                tx.rollback()


def test_actual_schema_drift_is_detected_without_persisting_changes():
    snapshot = load_snapshot(Settings().data_dir)
    with connect(DatabaseSettings()) as connection:
        with connection.transaction(force_rollback=True):
            connection.execute(
                "ALTER TABLE retailvision.product_suppliers "
                "DROP CONSTRAINT product_suppliers_supplier_id_fkey"
            )
            with pytest.raises(ValueError, match="schema drift"):
                verify(connection, snapshot)
