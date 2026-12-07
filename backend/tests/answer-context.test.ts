import { describe, expect, it } from "vitest";
import { buildEvidenceContext } from "../src/answer/context.js";
import { EVIDENCE_CONTEXT_VERSION } from "../src/answer/types.js";
import type {
  Relationship,
  RetrievalResponse,
  Retail,
  Supplier,
} from "../src/retrieval/schemas.js";

const pidA = "OFF_0011110605870";
const pidB = "OFF_0011110604286";

function product(id: string, name: string) {
  return {
    product_id: id,
    barcode: id.slice(4),
    product_name: name,
    brand: "Fixture Brand",
    category: "Meat",
    ingredients: "Beef",
    nutrition: { energy_100g: 250 },
    nutrition_basis: "100g",
    country: "United States",
    packaging: "Vacuum pack",
    quantity: "500 g",
    source: "Open Food Facts",
    source_product_url: `https://world.openfoodfacts.org/product/${id.slice(4)}`,
    image_url: "",
    image_valid: true,
    image_format: "JPEG",
    nutrition_review_required: false,
    brand_normalized: ["fixture brand"],
    category_normalized: ["en:meat"],
  };
}

function retailRow(id: string, stock: number | null): Retail {
  return {
    product_id: id,
    placement_id: `PLC_STORE_004_${id}`,
    store_id: "STORE_004",
    store_name: "Fixture Store",
    shelf_id: "SHELF_004_01",
    shelf_name: "Fresh",
    stock,
    reorder_level: 5,
    max_stock: 20,
    low_stock: stock !== null ? stock < 5 : null,
    stock_deficit: stock !== null ? Math.max(5 - stock, 0) : null,
    units_sold_7d: 3,
    units_sold_30d: 15,
    base_price: "450.00",
    current_price: "405.00",
    currency: "INR",
    promotion: null,
    is_synthetic: true,
  };
}

const supplier: Supplier = {
  supplier_id: "SUP_029",
  supplier_name: "Fixture Supply Co",
  region: "Test",
  is_synthetic: true,
};

function relationship(id: string, type: Relationship["type"]): Relationship {
  return {
    relationship_id: `${type}:${id}`,
    type,
    from: `Product:${id}`,
    to: type === "SUPPLIES" ? `Supplier:SUP_029` : `Category:en:meat`,
    context: { is_synthetic: true },
  };
}

function candidate(id: string, rank: number, overrides: Record<string, unknown> = {}) {
  return {
    product_id: id,
    rank,
    ranking_score: 0.5 - rank * 0.01,
    ranking_method: "weighted_reciprocal_rank_fusion_k60" as const,
    confidence: {
      kind: "uncalibrated_retrieval_support" as const,
      supporting_searches: 2,
      possible_searches: 2,
      recognition_accuracy: null,
    },
    vector_evidence: [
      {
        channel: "text_to_text",
        query_modality: "text" as const,
        target_modality: "text" as const,
        rank: 1,
        cosine_similarity: 0.91,
        point_id: "006cc383-01c7-5eb5-bb62-106683fcd76f",
      },
    ],
    product: product(id, `Product ${id}`),
    embedding_availability: { text: true, image: true },
    retail: [retailRow(id, 2)],
    supplier,
    relationships: [relationship(id, "SUPPLIES"), relationship(id, "BELONGS_TO")],
    missing_data: [],
    sources: [
      {
        system: "qdrant" as const,
        record: "product_point",
        id: "006cc383-01c7-5eb5-bb62-106683fcd76f",
      },
      { system: "postgresql" as const, record: "products", id },
      {
        system: "postgresql" as const,
        record: "placement_inventory_sales_prices_promotions",
        id: `PLC_STORE_004_${id}`,
      },
      { system: "postgresql" as const, record: "suppliers", id: "SUP_029" },
      { system: "neo4j" as const, record: "SUPPLIES", id: `edge-${id}-1` },
      { system: "neo4j" as const, record: "BELONGS_TO", id: `edge-${id}-2` },
    ],
    ...overrides,
  };
}

function response(overrides: Record<string, unknown> = {}): RetrievalResponse {
  return {
    request_id: "3f8b2c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f",
    status: "ok",
    query: {
      mode: "reference",
      embedding_origins: ["catalog_reference"],
      provider_calls: 0,
    },
    snapshot: {
      id: "cb46791bae0de396d9b909e2bdb76f8530b90cd9b21b60aa2cfc10c28a614fff",
      operational_as_of: "2026-09-17",
      retail_is_synthetic: true,
    },
    coverage: {
      products: 3000,
      text_vectors: 1148,
      image_vectors: 838,
      text_pending: 1852,
      image_pending: 1197,
      scope_products: 3000,
    },
    filters: { stock_status: "any", active_promotions_only: false },
    source_status: { postgresql: "available", qdrant: "available", neo4j: "available" },
    candidates: [candidate(pidA, 1)],
    warnings: [
      "SIMILARITY_IS_NOT_RECOGNITION_ACCURACY",
      "RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA",
      "PARTIAL_EMBEDDING_COVERAGE",
    ],
    ...overrides,
  } as RetrievalResponse;
}

describe("buildEvidenceContext", () => {
  it("converts a successful retrieval response preserving identity and provenance", () => {
    const packet = buildEvidenceContext(response());
    expect(packet.context_version).toBe(EVIDENCE_CONTEXT_VERSION);
    expect(packet.request_id).toBe("3f8b2c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f");
    expect(packet.retrieval.status).toBe("ok");
    expect(packet.retrieval.snapshot.retail_is_synthetic).toBe(true);
    expect(packet.retrieval.warnings).toEqual([
      "SIMILARITY_IS_NOT_RECOGNITION_ACCURACY",
      "RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA",
      "PARTIAL_EMBEDDING_COVERAGE",
    ]);
    const item = packet.candidates[0]!;
    expect(item.product_id).toBe(pidA);
    expect(item.rank).toBe(1);
    expect(item.product.product_name).toBe(`Product ${pidA}`);
    expect(item.retail[0]!.stock).toBe(2);
    expect(item.supplier!.supplier_id).toBe("SUP_029");
    expect(item.relationships).toHaveLength(2);
    expect(item.sources).toHaveLength(6);
    expect(item.vector_evidence[0]!.cosine_similarity).toBe(0.91);
    expect(item.ranking.interpretation).toBe("ordinal_retrieval_support_not_a_probability");
  });

  it("preserves ranked candidate order for multiple candidates", () => {
    const packet = buildEvidenceContext(
      response({ candidates: [candidate(pidA, 1), candidate(pidB, 2)] }),
    );
    expect(packet.candidates.map((c) => c.product_id)).toEqual([pidA, pidB]);
    expect(packet.candidates.map((c) => c.rank)).toEqual([1, 2]);
  });

  it("keeps missing product attributes and missing_data markers verbatim", () => {
    const sparse = candidate(pidA, 1, {
      product: { ...product(pidA, "Sparse"), category: "", ingredients: "" },
      missing_data: ["category", "ingredients"],
    });
    const packet = buildEvidenceContext(response({ candidates: [sparse] }));
    const item = packet.candidates[0]!;
    expect(item.product.category).toBe("");
    expect(item.missing_data).toEqual(["category", "ingredients"]);
  });

  it("marks absent supplier as unavailable, never as nonexistent", () => {
    const packet = buildEvidenceContext(
      response({
        candidates: [candidate(pidA, 1, { supplier: null, missing_data: ["supplier"] })],
      }),
    );
    const item = packet.candidates[0]!;
    expect(item.supplier).toBeNull();
    expect(item.supplier_status).toBe("unavailable_unknown");
    expect(item.missing_data).toContain("supplier");
  });

  it("marks absent retail placements explicitly", () => {
    const packet = buildEvidenceContext(
      response({
        candidates: [candidate(pidA, 1, { retail: [], missing_data: ["retail_placements"] })],
      }),
    );
    const item = packet.candidates[0]!;
    expect(item.retail).toEqual([]);
    expect(item.missing_data).toContain("retail_placements");
  });

  it("marks null stock as unknown rather than out of stock", () => {
    const packet = buildEvidenceContext(
      response({ candidates: [candidate(pidA, 1, { retail: [retailRow(pidA, null)] })] }),
    );
    const row = packet.candidates[0]!.retail[0]!;
    expect(row.stock).toBeNull();
    expect(row.stock_interpretation).toBe("unknown_not_out_of_stock");
    const zero = buildEvidenceContext(
      response({ candidates: [candidate(pidA, 1, { retail: [retailRow(pidA, 0)] })] }),
    );
    expect(zero.candidates[0]!.retail[0]!.stock_interpretation).toBe("snapshot_value");
  });

  it("always carries the synthetic-data grounding warning", () => {
    const packet = buildEvidenceContext(response());
    expect(packet.grounding.synthetic_retail_data).toBe(true);
    expect(packet.grounding.required_warning).toBe("RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA");
    expect(packet.grounding.similarity_is_not_recognition_accuracy).toBe(true);
    expect(packet.grounding.missing_fields_mean).toBe("unknown_never_negative_facts");
    expect(packet.retrieval.warnings).toContain("RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA");
  });

  it("preserves graph relationships and sources verbatim", () => {
    const rels = Array.from({ length: 4 }, () => relationship(pidA, "LOCATED_ON"));
    rels.forEach((r, i) => (r.relationship_id = `rel-${i}`));
    const packet = buildEvidenceContext(
      response({ candidates: [candidate(pidA, 1, { relationships: rels })] }),
    );
    expect(packet.candidates[0]!.relationships.map((r) => r.relationship_id)).toEqual([
      "rel-0",
      "rel-1",
      "rel-2",
      "rel-3",
    ]);
    expect(packet.candidates[0]!.sources.every((s) => s.id.length > 0)).toBe(true);
  });

  it("is deterministic across repeated calls", () => {
    const input = response({
      candidates: [candidate(pidA, 1), candidate(pidB, 2)],
    });
    expect(buildEvidenceContext(input)).toEqual(buildEvidenceContext(input));
  });

  it("limits candidates to maxCandidates (default 5) and reports the drop", () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      candidate(`OFF_000000000${String(i).padStart(4, "0")}`, i + 1),
    );
    const packet = buildEvidenceContext(response({ candidates: many }));
    expect(packet.candidates).toHaveLength(5);
    expect(packet.truncation.candidates).toMatchObject({
      limit: 5,
      available: 8,
      returned: 5,
      dropped: 3,
    });
    const custom = buildEvidenceContext(response({ candidates: many }), { maxCandidates: 2 });
    expect(custom.candidates).toHaveLength(2);
    expect(custom.truncation.candidates.dropped).toBe(6);
  });

  it("limits relationships and retail placements per candidate with explicit truncation", () => {
    const rels = Array.from({ length: 15 }, (_, i) => {
      const r = relationship(pidA, "LOCATED_ON");
      r.relationship_id = `rel-${String(i).padStart(2, "0")}`;
      return r;
    });
    const retail = Array.from({ length: 8 }, (_, i) => ({
      ...retailRow(pidA, i),
      placement_id: `PLC_${i}`,
    }));
    const packet = buildEvidenceContext(
      response({ candidates: [candidate(pidA, 1, { relationships: rels, retail })] }),
      { maxRelationshipsPerCandidate: 10, maxRetailPlacementsPerCandidate: 5 },
    );
    const item = packet.candidates[0]!;
    expect(item.relationships).toHaveLength(10);
    expect(item.relationships_truncated).toBe(true);
    expect(item.retail).toHaveLength(5);
    expect(item.retail_truncated).toBe(true);
    expect(packet.truncation.relationships_per_candidate.truncated_product_ids).toEqual([pidA]);
    expect(packet.truncation.retail_placements_per_candidate.truncated_product_ids).toEqual([pidA]);
  });

  it("drops lowest-ranked candidates deterministically when serialized size exceeds the limit", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      candidate(`OFF_000000000${String(i).padStart(4, "0")}`, i + 1),
    );
    const full = JSON.stringify(buildEvidenceContext(response({ candidates: many })));
    const packet = buildEvidenceContext(response({ candidates: many }), {
      maxSerializedBytes: Math.floor(full.length / 2),
    });
    expect(packet.truncation.serialized_bytes.actual).toBeLessThanOrEqual(
      Math.floor(full.length / 2),
    );
    expect(packet.truncation.serialized_bytes.candidates_dropped_for_size).toBeGreaterThan(0);
    expect(packet.truncation.candidates.returned).toBe(packet.candidates.length);
    // Highest-ranked candidates survive.
    expect(packet.candidates[0]!.rank).toBe(1);
    expect(packet.candidates.map((c) => c.rank)).toEqual(
      [...packet.candidates.map((c) => c.rank)].sort((a, b) => a - b),
    );
  });

  it("handles empty candidate lists without inventing evidence", () => {
    const packet = buildEvidenceContext(response({ status: "no_matches", candidates: [] }));
    expect(packet.candidates).toEqual([]);
    expect(packet.retrieval.status).toBe("no_matches");
    expect(packet.truncation.candidates).toMatchObject({
      available: 0,
      returned: 0,
      dropped: 0,
    });
    expect(packet.truncation.serialized_bytes.actual).toBeGreaterThan(0);
  });

  it("preserves partial retrieval status and degraded source status", () => {
    const packet = buildEvidenceContext(
      response({
        status: "partial",
        source_status: { postgresql: "available", qdrant: "available", neo4j: "unavailable" },
        warnings: [
          "SIMILARITY_IS_NOT_RECOGNITION_ACCURACY",
          "RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA",
          "PARTIAL_EMBEDDING_COVERAGE",
          "GRAPH_UNAVAILABLE",
        ],
        candidates: [candidate(pidA, 1, { relationships: [], missing_data: ["graph"] })],
      }),
    );
    expect(packet.retrieval.status).toBe("partial");
    expect(packet.retrieval.source_status.neo4j).toBe("unavailable");
    expect(packet.retrieval.warnings).toContain("GRAPH_UNAVAILABLE");
    expect(packet.candidates[0]!.relationships).toEqual([]);
    expect(packet.candidates[0]!.missing_data).toContain("graph");
  });

  it("does not mutate the original retrieval response", () => {
    const input = response({
      candidates: [candidate(pidA, 1, { retail: [retailRow(pidA, null)] })],
    });
    const before = JSON.stringify(input);
    buildEvidenceContext(input, { maxCandidates: 0 });
    expect(JSON.stringify(input)).toBe(before);
  });
});
