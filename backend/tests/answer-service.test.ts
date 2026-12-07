import { describe, expect, it, vi } from "vitest";
import { AnswerService } from "../src/answer/service.js";
import { LlmError, type LlmGeneration, type LlmProvider } from "../src/answer/llm.js";
import type { RetrievalResponse, RetrievalRequest } from "../src/retrieval/schemas.js";
import { RetrievalError } from "../src/retrieval/errors.js";

const pidA = "OFF_0011110605870";
const pidB = "OFF_0011110604286";
const requestId = "3f8b2c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f";
const sourceQdrant = "006cc383-01c7-5eb5-bb62-106683fcd76f";
const sourceNeo4j = "edge-1";

function candidate(id: string, rank: number) {
  return {
    product_id: id,
    rank,
    ranking_score: 0.5,
    ranking_method: "weighted_reciprocal_rank_fusion_k60" as const,
    confidence: {
      kind: "uncalibrated_retrieval_support" as const,
      supporting_searches: 1,
      possible_searches: 2,
      recognition_accuracy: null,
    },
    vector_evidence: [
      {
        channel: "text_to_text",
        query_modality: "text" as const,
        target_modality: "text" as const,
        rank: 1,
        cosine_similarity: 0.9,
        point_id: sourceQdrant,
      },
    ],
    product: {
      product_id: id,
      barcode: id.slice(4),
      product_name: `Product ${id}`,
      brand: "Fixture Brand",
      category: "Meat",
      ingredients: "Beef",
      nutrition: {},
      nutrition_basis: "100g",
      country: "United States",
      packaging: "Pack",
      quantity: "500 g",
      source: "Open Food Facts",
      source_product_url: "https://example.test",
      image_url: "",
      image_valid: true,
      image_format: "JPEG",
      nutrition_review_required: false,
      brand_normalized: ["fixture brand"],
      category_normalized: ["en:meat"],
    },
    embedding_availability: { text: true, image: false },
    retail: [
      {
        product_id: id,
        placement_id: `PLC_${id}`,
        store_id: "STORE_004",
        store_name: "Fixture Store",
        shelf_id: "SHELF_004_01",
        shelf_name: "Fresh",
        stock: 7,
        reorder_level: 5,
        max_stock: 20,
        low_stock: false,
        stock_deficit: 0,
        units_sold_7d: 3,
        units_sold_30d: 15,
        base_price: "450.00",
        current_price: "450.00",
        currency: "INR" as const,
        promotion: null,
        is_synthetic: true as const,
      },
    ],
    supplier: {
      supplier_id: "SUP_029",
      supplier_name: "Fixture Supply",
      region: "Test",
      is_synthetic: true as const,
    },
    relationships: [
      {
        relationship_id: sourceNeo4j,
        type: "SUPPLIES" as const,
        from: "Supplier:SUP_029",
        to: `Product:${id}`,
        context: { is_synthetic: true },
      },
    ],
    missing_data: [],
    sources: [
      { system: "qdrant" as const, record: "product_point", id: sourceQdrant },
      { system: "postgresql" as const, record: "products", id: `products:${id}` },
      {
        system: "postgresql" as const,
        record: "placement_inventory_sales_prices_promotions",
        id: `PLC_${id}`,
      },
      { system: "postgresql" as const, record: "suppliers", id: "SUP_029" },
      { system: "neo4j" as const, record: "SUPPLIES", id: sourceNeo4j },
    ],
  };
}

function retrievalResponse(overrides: Record<string, unknown> = {}): RetrievalResponse {
  return {
    request_id: requestId,
    status: "ok",
    query: { mode: "text", embedding_origins: ["query_cache"], provider_calls: 0 },
    snapshot: {
      id: "snap",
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

const retrievalRequest = {
  text: "bison",
  top_k: 5,
  min_similarity: 0,
  filters: { stock_status: "any" as const, active_promotions_only: false },
};

function provider(generate: LlmProvider["generate"]): LlmProvider {
  return { name: "groq", configured: true, generate };
}

function generation(text: string, overrides: Partial<LlmGeneration> = {}): LlmGeneration {
  return {
    text,
    model: "openai/gpt-oss-120b",
    usage: { prompt_tokens: 500, completion_tokens: 40, total_tokens: 540 },
    finishReason: "stop",
    refusal: null,
    ...overrides,
  };
}

function validModelJson(
  claims: unknown[] = [
    {
      text: "Product OFF_0011110605870 has 7 units in stock (synthetic snapshot).",
      product_id: pidA,
      source_ids: [`products:${pidA}`, `PLC_${pidA}`],
    },
  ],
) {
  return JSON.stringify({ evidence_sufficient: true, answer: "ignored free text", claims });
}

function service(retrieve: ReturnType<typeof vi.fn>, generate: LlmProvider["generate"]) {
  return new AnswerService({
    retrieval: { retrieve },
    provider: provider(generate),
  });
}

describe("AnswerService", () => {
  it("runs retrieval → context → provider → validated answer", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    const generate = vi.fn(async () => generation(validModelJson()));
    const result = await service(retrieve, generate).answer(retrievalRequest as RetrievalRequest);
    expect(result.status).toBe("answered");
    expect(result.claims).toHaveLength(1);
    expect(result.claims[0]!.product_id).toBe(pidA);
    expect(result.claims[0]!.sources.map((s) => s.id)).toContain(`products:${pidA}`);
    // Displayed answer is rendered from validated claims, not the model's free text.
    expect(result.answer).toContain("7 units in stock");
    expect(result.answer).not.toContain("ignored free text");
    expect(result.provider.calls).toBe(1);
    expect(result.provider.usage!.total_tokens).toBe(540);
    expect(result.grounding.semantic_entailment_verified).toBe(false);
    expect(result.warnings).toContain("RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA");
    expect(result.warnings).toContain("PARTIAL_EMBEDDING_COVERAGE");
    // Provider received the serialized evidence packet with grounding instructions.
    const call = generate.mock.calls[0]![0];
    expect(call.jsonMode).toBe(true);
    expect(call.system).toContain("Never invent");
    expect(call.user).toContain("Question: bison");
    const packetJson = call.user.split("EvidenceContextPacket (JSON):\n")[1]!;
    expect(JSON.parse(packetJson).candidates[0].product_id).toBe(pidA);
  });

  it("returns insufficient_evidence without calling the provider when retrieval is empty", async () => {
    const retrieve = vi.fn(async () => retrievalResponse({ status: "no_matches", candidates: [] }));
    const generate = vi.fn();
    const result = await service(retrieve, generate).answer(retrievalRequest as RetrievalRequest);
    expect(result.status).toBe("insufficient_evidence");
    expect(result.answer).toBeNull();
    expect(result.provider.calls).toBe(0);
    expect(generate).not.toHaveBeenCalled();
  });

  it("returns insufficient_evidence when the model reports insufficient evidence", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    const generate = vi.fn(async () =>
      generation(JSON.stringify({ evidence_sufficient: false, answer: "", claims: [] })),
    );
    const result = await service(retrieve, generate).answer(retrievalRequest as RetrievalRequest);
    expect(result.status).toBe("insufficient_evidence");
    expect(result.provider.calls).toBe(1);
  });

  it("marks answers partial when retrieval itself was partial", async () => {
    const retrieve = vi.fn(async () => retrievalResponse({ status: "partial" }));
    const generate = vi.fn(async () => generation(validModelJson()));
    const result = await service(retrieve, generate).answer(retrievalRequest as RetrievalRequest);
    expect(result.status).toBe("partial");
    expect(result.retrieval.status).toBe("partial");
  });

  it("rejects claims citing unknown product IDs", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    const generate = vi.fn(async () =>
      generation(
        validModelJson([
          {
            text: "Invented product claim",
            product_id: "OFF_9999999999999",
            source_ids: ["x"],
          },
        ]),
      ),
    );
    const result = await service(retrieve, generate).answer(retrievalRequest as RetrievalRequest);
    expect(result.status).toBe("grounding_failed");
    expect(result.claims).toEqual([]);
    expect(result.grounding.violations[0]!.reasons).toContain("unknown_product_id");
    expect(result.warnings).toContain("GROUNDING_CLAIMS_FILTERED");
  });

  it("rejects claims citing unknown source IDs", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    const generate = vi.fn(async () =>
      generation(
        validModelJson([
          {
            text: "Claim with fabricated source",
            product_id: pidA,
            source_ids: ["postgresql:products:FAKE"],
          },
        ]),
      ),
    );
    const result = await service(retrieve, generate).answer(retrievalRequest as RetrievalRequest);
    expect(result.status).toBe("grounding_failed");
    expect(result.grounding.violations[0]!.reasons).toContain(
      "unknown_source_id:postgresql:products:FAKE",
    );
  });

  it("rejects claims with no source references", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    const generate = vi.fn(async () =>
      generation(validModelJson([{ text: "Unsourced claim", product_id: pidA, source_ids: [] }])),
    );
    const result = await service(retrieve, generate).answer(retrievalRequest as RetrievalRequest);
    expect(result.status).toBe("grounding_failed");
    expect(result.grounding.violations[0]!.reasons).toContain("missing_source_ids");
  });

  it("keeps valid claims and filters invalid ones as partial", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    const generate = vi.fn(async () =>
      generation(
        validModelJson([
          {
            text: "Valid grounded claim",
            product_id: pidA,
            source_ids: [`products:${pidA}`],
          },
          {
            text: "Hallucinated claim",
            product_id: pidB,
            source_ids: ["bogus"],
          },
        ]),
      ),
    );
    const result = await service(retrieve, generate).answer(retrievalRequest as RetrievalRequest);
    expect(result.status).toBe("partial");
    expect(result.claims).toHaveLength(1);
    expect(result.claims[0]!.text).toBe("Valid grounded claim");
    expect(result.answer).toContain("Valid grounded claim");
    expect(result.answer).not.toContain("Hallucinated claim");
    expect(result.grounding.generated_claims).toBe(2);
    expect(result.grounding.valid_claims).toBe(1);
    expect(result.grounding.rejected_claims).toBe(1);
  });

  it("propagates retrieval failures without calling the provider", async () => {
    const retrieve = vi.fn(async () => {
      throw new RetrievalError(503, "POSTGRES_UNAVAILABLE", "down");
    });
    const generate = vi.fn();
    await expect(
      service(retrieve, generate).answer(retrievalRequest as RetrievalRequest),
    ).rejects.toMatchObject({ code: "POSTGRES_UNAVAILABLE" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("propagates provider not-configured, timeout and rate-limit errors", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    for (const failure of [
      new LlmError(503, "LLM_NOT_CONFIGURED", "no key"),
      new LlmError(504, "LLM_TIMEOUT", "slow"),
      new LlmError(429, "LLM_RATE_LIMITED", "quota", 30),
    ]) {
      const generate = vi.fn(async () => {
        throw failure;
      });
      await expect(
        service(retrieve, generate).answer(retrievalRequest as RetrievalRequest),
      ).rejects.toBe(failure);
    }
  });

  it("rejects malformed model JSON and invalid output structure", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    const badJson = service(
      retrieve,
      vi.fn(async () => generation("not-json{{")),
    );
    await expect(badJson.answer(retrievalRequest as RetrievalRequest)).rejects.toMatchObject({
      code: "LLM_INVALID_JSON",
    });

    const badShape = service(
      retrieve,
      vi.fn(async () => generation(JSON.stringify({ answer: "x", claims: "nope" }))),
    );
    await expect(badShape.answer(retrievalRequest as RetrievalRequest)).rejects.toMatchObject({
      code: "LLM_INVALID_OUTPUT",
    });
  });

  it("rejects refusals and truncated output", async () => {
    const retrieve = vi.fn(async () => retrievalResponse());
    const refused = service(
      retrieve,
      vi.fn(async () => generation("", { refusal: "cannot" })),
    );
    await expect(refused.answer(retrievalRequest as RetrievalRequest)).rejects.toMatchObject({
      code: "LLM_REFUSAL",
    });

    const truncated = service(
      retrieve,
      vi.fn(async () => generation(validModelJson(), { finishReason: "length" })),
    );
    await expect(truncated.answer(retrievalRequest as RetrievalRequest)).rejects.toMatchObject({
      code: "LLM_INCOMPLETE_OUTPUT",
    });
  });
});
