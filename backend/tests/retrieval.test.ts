import pino from "pino";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { RetrievalError } from "../src/retrieval/errors.js";
import { expectedRelationships, validateRelationships } from "../src/retrieval/graph.js";
import { pointId } from "../src/retrieval/identity.js";
import { rankCandidates } from "../src/retrieval/fusion.js";
import {
  requestSchema,
  type Channel,
  type Evidence,
  type RetrievalRequest,
} from "../src/retrieval/schemas.js";
import { RetrievalService } from "../src/retrieval/service.js";
import { VectorClient } from "../src/retrieval/vectors.js";

const pid = "OFF_00000758";
const unit = [1, ...Array<number>(127).fill(0)];
function fixture() {
  const evidence: Evidence = {
    product: {
      product_id: pid,
      barcode: "00000758",
      product_name: "Fixture",
      brand: "Brand",
      category: "Snacks",
      ingredients: "Oats",
      nutrition: { sugars_100g: 1 },
      nutrition_basis: "100g",
      country: "India",
      packaging: "Bag",
      quantity: "100 g",
      source: "Open Food Facts",
      source_product_url: `https://world.openfoodfacts.org/product/00000758`,
      image_url: "",
      image_valid: true,
      image_format: "JPEG",
      image_sha256: "abc",
      nutrition_review_required: false,
      search_text: "Product: Fixture",
      brand_normalized: ["brand"],
      category_normalized: ["en:snacks"],
    },
    supplier: {
      supplier_id: "SUP_001",
      supplier_name: "Fictional supply",
      region: "Test",
      is_synthetic: true,
    },
    retail: [
      {
        product_id: pid,
        placement_id: "PLC_1",
        store_id: "STORE_001",
        store_name: "Fictional store",
        shelf_id: "SHELF_001_01",
        shelf_name: "Snacks",
        stock: 2,
        reorder_level: 10,
        max_stock: 30,
        low_stock: true,
        stock_deficit: 8,
        units_sold_7d: 3,
        units_sold_30d: 15,
        base_price: "100.00",
        current_price: "90.00",
        currency: "INR",
        promotion: {
          promotion_id: "PROMO_001",
          promotion_name: "Fictional offer",
          promotion_type: "SEASONAL",
          discount_percentage: 10,
          start_date: "2026-09-01",
          end_date: "2026-09-30",
          active: true,
          is_synthetic: true,
        },
        is_synthetic: true,
      },
    ],
  };
  const context = {
    snapshot_id: "snapshot",
    as_of_date: "2026-09-17",
    products: 2,
    image_targets: 2,
  };
  const sql = {
    context: vi.fn(async () => context),
    eligible: vi.fn(async () => [pid]),
    hydrate: vi.fn(async () => new Map([[pid, evidence]])),
    close: vi.fn(async () => {}),
  };
  const vectors = {
    coverage: vi.fn(async () => ({ text: 1, image: 1 })),
    embed: vi.fn(async (q: RetrievalRequest) => ({
      provider_calls: 0,
      vectors: [
        ...(q.text
          ? [
              {
                modality: "text" as const,
                values: unit,
                cache_key: "q",
                origin: "query_cache" as const,
              },
            ]
          : []),
        ...(q.image
          ? [
              {
                modality: "image" as const,
                values: unit,
                cache_key: "i",
                origin: "query_cache" as const,
              },
            ]
          : []),
      ],
    })),
    search: vi.fn(async () => [{ id: pointId(pid), score: 0.8, payload: { product_id: pid } }]),
    stored: vi.fn(async () => new Map([[pid, { text: unit, image: unit }]])),
  };
  const graph = {
    retrieve: vi.fn(
      async () => new Map([[pid, { relationships: expectedRelationships(evidence), missing: 0 }]]),
    ),
    close: vi.fn(async () => {}),
  };
  return {
    evidence,
    context,
    sql,
    vectors,
    graph,
    service: new RetrievalService(sql, vectors, graph),
  };
}
const image = { mime_type: "image/png", data_base64: "AAAA" }; // Input-shape fixture; pixels validated in Python.

describe("unified retrieval", () => {
  it.each([{ text: "oats" }, { image }, { text: "oats", image }])(
    "retrieves and fuses supported input forms: %j",
    async (body) => {
      const f = fixture();
      const result = await f.service.retrieve(requestSchema.parse(body));
      expect(result.status).toBe("ok");
      expect(result.candidates).toHaveLength(1);
      const item = result.candidates[0]!;
      expect(item.product_id).toBe(pid);
      expect(item.retail[0]!.stock).toBe(2);
      expect(item.retail[0]!.current_price).toBe("90.00");
      expect(item.supplier!.is_synthetic).toBe(true);
      expect(item.confidence.recognition_accuracy).toBeNull();
      expect(item.relationships.some((r) => r.type === "HAS_PROMOTION")).toBe(true);
      expect(item.product).not.toHaveProperty("search_text");
      expect(result.warnings).toContain("PARTIAL_EMBEDDING_COVERAGE");
      expect(item.vector_evidence).toHaveLength(body.text && body.image ? 4 : 2);
    },
  );
  it("uses an existing reference vector without an embedding call", async () => {
    const f = fixture();
    await f.service.retrieve(
      requestSchema.parse({ reference: { product_id: pid, modality: "text" } }),
    );
    expect(f.vectors.embed).not.toHaveBeenCalled();
  });
  it("reports a pending reference embedding instead of inventing one", async () => {
    const f = fixture();
    f.vectors.stored.mockResolvedValue(
      new Map([[pid, { text: unit, image: undefined as unknown as number[] }]]),
    );
    await expect(
      f.service.retrieve(
        requestSchema.parse({ reference: { product_id: pid, modality: "image" } }),
      ),
    ).rejects.toMatchObject({ code: "EMBEDDING_PENDING", status: 409 });
    expect(f.vectors.embed).not.toHaveBeenCalled();
  });
  it("fails if retrieved IDs lack SQL records", async () => {
    const f = fixture();
    f.sql.hydrate.mockResolvedValue(new Map());
    await expect(f.service.retrieve(requestSchema.parse({ text: "oats" }))).rejects.toMatchObject({
      code: "PRODUCT_MAPPING_FAILED",
    });
  });
  it("returns empty results for no matches without fabricated evidence", async () => {
    const f = fixture();
    f.vectors.search.mockResolvedValue([]);
    const result = await f.service.retrieve(requestSchema.parse({ text: "oats" }));
    expect(result.status).toBe("no_matches");
    expect(result.candidates).toEqual([]);
    expect(f.graph.retrieve).not.toHaveBeenCalled();
  });
  it("avoids provider work when structured scope is empty", async () => {
    const f = fixture();
    f.sql.eligible.mockResolvedValue([]);
    const result = await f.service.retrieve(
      requestSchema.parse({ text: "oats", filters: { store_id: "STORE_001" } }),
    );
    expect(result.candidates).toEqual([]);
    expect(f.vectors.embed).not.toHaveBeenCalled();
  });
  it.each(["postgresql", "qdrant"])("fails closed on mandatory %s failure", async (which) => {
    const f = fixture();
    if (which === "postgresql")
      f.sql.context.mockRejectedValue(
        new RetrievalError(503, "POSTGRES_UNAVAILABLE", "Unavailable"),
      );
    else
      f.vectors.coverage.mockRejectedValue(
        new RetrievalError(503, "QDRANT_UNAVAILABLE", "Unavailable"),
      );
    await expect(f.service.retrieve(requestSchema.parse({ text: "oats" }))).rejects.toMatchObject({
      status: 503,
    });
    expect(f.vectors.embed).not.toHaveBeenCalled();
  });
  it("labels graph unavailability and missing structured values explicitly", async () => {
    const f = fixture();
    f.evidence.supplier = null;
    f.evidence.retail[0]!.stock = null;
    f.graph.retrieve.mockRejectedValue(new RetrievalError(503, "NEO4J_UNAVAILABLE", "Unavailable"));
    const result = await f.service.retrieve(requestSchema.parse({ text: "oats" }));
    expect(result.status).toBe("partial");
    expect(result.candidates[0]!.relationships).toEqual([]);
    expect(result.candidates[0]!.missing_data).toEqual(
      expect.arrayContaining(["graph", "supplier", "inventory:PLC_1"]),
    );
  });
  it("fails on a graph snapshot mismatch rather than attributing unrelated data", async () => {
    const f = fixture();
    f.graph.retrieve.mockRejectedValue(new RetrievalError(503, "DATASET_MISMATCH", "Mismatch"));
    await expect(f.service.retrieve(requestSchema.parse({ text: "oats" }))).rejects.toMatchObject({
      code: "DATASET_MISMATCH",
    });
  });
});

describe("graph and ranking integrity", () => {
  it("matches the Python UUID storage adapter", () =>
    expect(pointId(pid)).toBe("b5ff3c42-ea1d-5b10-a17f-fbfdbf796257"));
  it("deduplicates channels and preserves deterministic ranking", () => {
    const hit = { id: pointId(pid), score: 0.9, payload: { product_id: pid } };
    const channels: Channel[] = [
      {
        name: "text_to_text",
        query_modality: "text",
        target_modality: "text",
        weight: 1,
        hits: [hit, hit],
      },
    ];
    expect(rankCandidates(channels, 5)).toHaveLength(1);
    expect(rankCandidates(channels, 5)[0]!.score).toBeCloseTo(1 / 61);
  });
  it("deduplicates graph edges and rejects edges from unrelated stores", () => {
    const f = fixture(),
      relationships = expectedRelationships(f.evidence),
      evidence = new Map([[pid, f.evidence]]);
    const raw = relationships.map((relationship) => ({ product_id: pid, relationship }));
    expect(validateRelationships([...raw, ...raw], evidence).get(pid)!.relationships).toHaveLength(
      relationships.length,
    );
    const wrong = structuredClone(raw);
    wrong[0]!.relationship.to = "Store:STORE_999";
    expect(() => validateRelationships(wrong, evidence)).toThrow("unrelated");
  });
});

describe("retrieval HTTP contract", () => {
  it.each([
    {},
    { text: " " },
    { text: "x".repeat(4001) },
    { text: "x", top_k: 0 },
    { image: { mime_type: "image/gif", data_base64: "AAAA" } },
    { image: { mime_type: "image/png", data_base64: "!" } },
    { text: "x", reference: { product_id: pid, modality: "text" } },
  ])("rejects invalid input %j", async (body) => {
    const f = fixture(),
      spy = vi.spyOn(f.service, "retrieve");
    const app = createApp({ logger: pino({ level: "silent" }), retrievalService: f.service });
    const response = await request(app).post("/api/v1/retrieval").send(body);
    expect(response.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });
  it("returns quota timing without exposing internal errors", async () => {
    const f = fixture();
    f.vectors.embed.mockRejectedValue(
      new RetrievalError(429, "EMBEDDING_COOLDOWN", "Paused", "2099-01-01T00:00:00Z"),
    );
    const response = await request(
      createApp({ logger: pino({ level: "silent" }), retrievalService: f.service }),
    )
      .post("/api/v1/retrieval")
      .send({ text: "test" });
    expect(response.status).toBe(429);
    expect(response.headers["retry-after"]).toBeDefined();
  });
  it("rejects malformed JSON and oversized request bodies", async () => {
    const app = createApp({
      logger: pino({ level: "silent" }),
      retrievalService: fixture().service,
    });
    expect(
      (
        await request(app)
          .post("/api/v1/retrieval")
          .set("Content-Type", "application/json")
          .send('{"text":')
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post("/api/v1/retrieval")
          .send({ text: "x".repeat(9 * 1024 * 1024) })
      ).status,
    ).toBe(413);
  });
});

describe("upstream vector contracts", () => {
  it("rejects an embedding response which silently drops a requested modality", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: "gemini-embedding-2",
          dimension: 128,
          vectors: [{ modality: "image", values: unit, cache_key: "x", origin: "query_cache" }],
          provider_calls: 0,
        }),
        { status: 200 },
      ),
    );
    const client = new VectorClient(
      {
        aiServiceUrl: "http://ai.test",
        qdrantUrl: "http://q.test",
        qdrantKey: "",
        collection: "test",
        model: "gemini-embedding-2",
        dimension: 128,
        timeoutMs: 1000,
      },
      fetcher,
    );
    await expect(
      client.embed(requestSchema.parse({ text: "question", image })),
    ).rejects.toMatchObject({ code: "QUERY_EMBEDDING_CONTRACT" });
  });
});
