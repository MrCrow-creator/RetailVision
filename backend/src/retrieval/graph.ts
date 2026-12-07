import { auth, driver, type Driver } from "neo4j-driver";
import { z } from "zod";
import { RetrievalError } from "./errors.js";
import { canonical, sha256 } from "./identity.js";
import { relationshipSchema, type Context, type Evidence, type Relationship } from "./schemas.js";

export function expectedRelationships(evidence: Evidence): Relationship[] {
  const result: Relationship[] = [];
  const product = `Product:${evidence.product.product_id}`;
  const add = (
    type: Relationship["type"],
    from: string,
    to: string,
    context: Relationship["context"] = {},
  ) => {
    result.push({
      relationship_id: sha256(canonical([type, from, to, context])),
      type,
      from,
      to,
      context,
    });
  };
  for (const id of evidence.product.category_normalized)
    add("BELONGS_TO", product, `Category:${id}`);
  for (const id of evidence.product.brand_normalized) add("HAS_PRODUCT", `Brand:${id}`, product);
  if (evidence.supplier)
    add("SUPPLIES", `Supplier:${evidence.supplier.supplier_id}`, product, { is_synthetic: true });
  for (const row of evidence.retail) {
    const context = {
      placement_id: row.placement_id,
      store_id: row.store_id,
      shelf_id: row.shelf_id,
      is_synthetic: true,
    };
    add("LOCATED_ON", product, `Shelf:${row.shelf_id}`, context);
    add("LOCATED_IN", `Shelf:${row.shelf_id}`, `Store:${row.store_id}`, { is_synthetic: true });
    if (row.promotion)
      add("HAS_PROMOTION", product, `Promotion:${row.promotion.promotion_id}`, context);
  }
  return result;
}
export function validateRelationships(
  raw: { product_id: string; relationship: Relationship }[],
  evidence: Map<string, Evidence>,
) {
  const expected = new Map(
    [...evidence].map(([pid, item]) => [
      pid,
      new Map(expectedRelationships(item).map((r) => [r.relationship_id, r])),
    ]),
  );
  const found = new Map([...evidence.keys()].map((pid) => [pid, new Map<string, Relationship>()]));
  for (const row of raw) {
    const valid = expected.get(row.product_id)?.get(row.relationship.relationship_id);
    if (!valid || canonical(valid) !== canonical(row.relationship)) {
      throw new RetrievalError(
        502,
        "GRAPH_EVIDENCE_MISMATCH",
        "Graph returned unrelated or inconsistent SQL relationships.",
      );
    }
    found.get(row.product_id)?.set(valid.relationship_id, valid);
  }
  return new Map(
    [...found].map(([pid, rows]) => [
      pid,
      {
        relationships: [...rows.values()].sort((a, b) =>
          a.relationship_id.localeCompare(b.relationship_id),
        ),
        missing: (expected.get(pid)?.size ?? 0) - rows.size,
      },
    ]),
  );
}
export class GraphEvidence {
  private connection: Driver | null;
  constructor(
    uri: string,
    username: string,
    password: string,
    private database: string,
    timeoutMs: number,
  ) {
    this.connection = password
      ? driver(uri, auth.basic(username, password), {
          connectionTimeout: timeoutMs,
          maxTransactionRetryTime: 0,
        })
      : null;
  }
  async close() {
    await this.connection?.close();
  }
  async retrieve(evidence: Map<string, Evidence>, context: Context) {
    if (!this.connection)
      throw new RetrievalError(503, "NEO4J_UNAVAILABLE", "Neo4j is not configured.");
    const session = this.connection.session({ database: this.database, defaultAccessMode: "READ" });
    try {
      const records = await session.executeRead(async (tx) => {
        const state = await tx.run(
          "MATCH (s:RVLoad {id:'main'}) RETURN s.snapshot_id AS snapshot_id",
        );
        if (
          state.records.length !== 1 ||
          state.records[0]?.get("snapshot_id") !== context.snapshot_id
        ) {
          throw new RetrievalError(503, "DATASET_MISMATCH", "SQL and graph snapshots differ.");
        }
        const result = await tx.run(
          `
          MATCH (p:RVEntity:Product)-[r:BELONGS_TO|LOCATED_ON|HAS_PROMOTION]->(n:RVEntity)
          WHERE p.product_id IN $ids AND (type(r)='BELONGS_TO' OR r.placement_id IN $placements)
          RETURN p.product_id AS product_id, type(r) AS kind, startNode(r).key AS source, endNode(r).key AS target, properties(r) AS props
          UNION ALL
          MATCH (n:RVEntity)-[r:HAS_PRODUCT|SUPPLIES]->(p:RVEntity:Product)
          WHERE p.product_id IN $ids
          RETURN p.product_id AS product_id, type(r) AS kind, startNode(r).key AS source, endNode(r).key AS target, properties(r) AS props
          UNION ALL
          MATCH (p:RVEntity:Product)-[l:LOCATED_ON]->(s:RVEntity:Shelf)-[r:LOCATED_IN]->(n:RVEntity:Store)
          WHERE p.product_id IN $ids AND l.placement_id IN $placements
          RETURN p.product_id AS product_id, type(r) AS kind, startNode(r).key AS source, endNode(r).key AS target, properties(r) AS props`,
          {
            ids: [...evidence.keys()],
            placements: [...evidence.values()].flatMap((e) => e.retail.map((r) => r.placement_id)),
          },
        );
        return result.records;
      });
      const rows = records.map((record) => {
        const props = z
          .record(z.string(), z.union([z.string(), z.boolean()]))
          .parse(record.get("props"));
        const { edge_key, ...scope } = props;
        return {
          product_id: z.string().parse(record.get("product_id")),
          relationship: relationshipSchema.parse({
            relationship_id: edge_key,
            type: record.get("kind"),
            from: record.get("source"),
            to: record.get("target"),
            context: scope,
          }),
        };
      });
      return validateRelationships(rows, evidence);
    } catch (error) {
      if (error instanceof RetrievalError) throw error;
      throw new RetrievalError(
        503,
        "NEO4J_UNAVAILABLE",
        "Graph evidence is temporarily unavailable.",
      );
    } finally {
      await session.close();
    }
  }
}
