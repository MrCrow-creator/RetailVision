import re
from pathlib import Path

from neo4j import GraphDatabase

from .graph_model import projection


def chunks(rows, size=500):
    for offset in range(0, len(rows), size):
        yield rows[offset : offset + size]


def verify(tx, snapshot_id, nodes, edges):
    state = tx.run(
        "MATCH (s:RVLoad {id:'main'}) RETURN properties(s)['snapshot_id'] AS id"
    ).single()
    if not state or state["id"] != snapshot_id:
        raise ValueError("Neo4j snapshot fingerprint mismatch")
    for label, expected in nodes.items():
        actual = [
            record["props"]
            for record in tx.run(f"MATCH (n:RVEntity:{label}) RETURN properties(n) AS props")
        ]
        if sorted(actual, key=lambda p: p["key"]) != sorted(expected, key=lambda p: p["key"]):
            raise ValueError(f"Neo4j node parity mismatch: {label}")
    total = tx.run("MATCH (n:RVEntity) RETURN count(n) AS count").single()["count"]
    if total != sum(map(len, nodes.values())):
        raise ValueError("Unexpected managed Neo4j nodes")
    for kind, expected in edges.items():
        actual = [
            dict(record)
            for record in tx.run(
                f"MATCH (a:RVEntity)-[r:{kind}]->(b:RVEntity) "
                "RETURN a.key AS left,b.key AS right,properties(r) AS properties"
            )
        ]

        def order(row):
            return row["properties"]["edge_key"]

        if sorted(actual, key=order) != sorted(expected, key=order):
            raise ValueError(f"Neo4j relationship parity mismatch: {kind}")
    total_edges = tx.run("MATCH (:RVEntity)-[r]->(:RVEntity) RETURN count(r) AS n").single()["n"]
    if total_edges != sum(map(len, edges.values())):
        raise ValueError("Unexpected managed Neo4j relationships")
    return {
        "nodes": {k: len(v) for k, v in nodes.items()},
        "relationships": {k: len(v) for k, v in edges.items()},
        "postgresql_parity": True,
        "total_nodes": total,
        "total_relationships": total_edges,
    }


def load_transaction(tx, snapshot_id, nodes, edges):
    state = tx.run(
        "MATCH (s:RVLoad {id:'main'}) RETURN properties(s)['snapshot_id'] AS id"
    ).single()
    if state and state["id"] != snapshot_id:
        raise ValueError("Different Neo4j snapshot: use a separate database")
    if not state and tx.run("MATCH (n:RVEntity) RETURN count(n) AS n").single()["n"]:
        raise ValueError("Refusing to adopt Neo4j nodes without snapshot provenance")
    tx.run("MERGE (s:RVLoad {id:'main'}) ON CREATE SET s.snapshot_id=$id", id=snapshot_id).consume()
    for label, rows in nodes.items():
        for batch in chunks(rows):
            tx.run(
                f"UNWIND $rows AS row MERGE (n:RVEntity:{label} {{key:row.key}}) SET n = row",
                rows=batch,
            ).consume()
    for kind, rows in edges.items():
        for batch in chunks(rows):
            tx.run(
                "UNWIND $rows AS row MATCH (a:RVEntity {key:row.left}), "
                "(b:RVEntity {key:row.right}) "
                f"MERGE (a)-[r:{kind} {{edge_key:row.properties.edge_key}}]->(b) "
                "SET r = row.properties",
                rows=batch,
            ).consume()
    return verify(tx, snapshot_id, nodes, edges)


def run(settings, snapshot, sql_data, validate_only=False):
    nodes, edges = projection(sql_data)
    with GraphDatabase.driver(
        settings.neo4j_uri,
        auth=(settings.neo4j_username, settings.neo4j_password.get_secret_value()),
        connection_timeout=settings.db_timeout_seconds,
    ) as driver:
        driver.verify_connectivity()
        with driver.session(database=settings.neo4j_database) as session:
            if not validate_only:
                script = (Path(__file__).parent / "migrations/001_graph.cypher").read_text()
                for statement in script.split(";"):
                    if statement.strip():
                        session.run(statement).consume()
                result = session.execute_write(load_transaction, snapshot.snapshot_id, nodes, edges)
            else:
                result = session.execute_read(verify, snapshot.snapshot_id, nodes, edges)
            result["constraints"] = len(list(session.run("SHOW CONSTRAINTS")))
            script = (Path(__file__).parent / "migrations/001_graph.cypher").read_text()
            required = set(re.findall(r"CREATE CONSTRAINT (\w+)", script))
            actual = {row["name"] for row in session.run("SHOW CONSTRAINTS YIELD name")}
            if not required <= actual:
                raise ValueError("Neo4j uniqueness constraint schema drift")
    return result
