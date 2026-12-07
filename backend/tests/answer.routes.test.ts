import pino from "pino";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { LlmError } from "../src/answer/llm.js";
import type { AnswerResponse } from "../src/answer/schemas.js";
import { RetrievalError } from "../src/retrieval/errors.js";

const requestId = "3f8b2c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f";

function answerResponse(status: AnswerResponse["status"]): AnswerResponse {
  return {
    request_id: requestId,
    status,
    answer: status === "insufficient_evidence" || status === "grounding_failed" ? null : "- Claim",
    claims:
      status === "insufficient_evidence" || status === "grounding_failed"
        ? []
        : [
            {
              text: "Claim",
              product_id: "OFF_0011110605870",
              source_ids: ["products:OFF_0011110605870"],
              sources: [
                {
                  system: "postgresql",
                  record: "products",
                  id: "products:OFF_0011110605870",
                },
              ],
            },
          ],
    retrieval: {
      request_id: requestId,
      status: "ok",
      mode: "text",
      embedding_origins: ["query_cache"],
      provider_calls: 0,
    },
    coverage: {
      products: 3000,
      text_vectors: 1148,
      image_vectors: 838,
      text_pending: 1852,
      image_pending: 1197,
      scope_products: 3000,
    },
    warnings: [
      "SIMILARITY_IS_NOT_RECOGNITION_ACCURACY",
      "RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA",
      "PARTIAL_EMBEDDING_COVERAGE",
    ],
    provider: {
      name: "groq",
      model: "openai/gpt-oss-120b",
      calls: 1,
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      finish_reason: "stop",
    },
    grounding: {
      generated_claims: 1,
      valid_claims: status === "answered" || status === "partial" ? 1 : 0,
      rejected_claims: status === "partial" ? 0 : status === "grounding_failed" ? 1 : 0,
      violations: [],
      semantic_entailment_verified: false,
    },
  };
}

function appWith(answer: ReturnType<typeof vi.fn>) {
  return createApp({
    logger: pino({ level: "silent" }),
    answerService: { answer },
  });
}

const validBody = { text: "is the bison in stock?" };

describe("POST /api/v1/answer", () => {
  it.each(["answered", "partial", "insufficient_evidence", "grounding_failed"] as const)(
    "returns 200 with status %s",
    async (status) => {
      const answer = vi.fn(async () => answerResponse(status));
      const response = await request(appWith(answer)).post("/api/v1/answer").send(validBody);
      expect(response.status).toBe(200);
      expect(response.body.status).toBe(status);
      expect(response.body.request_id).toBe(requestId);
      expect(response.headers["cache-control"]).toBe("no-store");
    },
  );

  it("passes the validated request (with schema defaults) to AnswerService", async () => {
    const answer = vi.fn(async () => answerResponse("answered"));
    await request(appWith(answer)).post("/api/v1/answer").send(validBody);
    expect(answer).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "is the bison in stock?",
        top_k: 5,
        min_similarity: 0,
      }),
    );
  });

  it.each([
    {},
    { text: " " },
    { text: "x".repeat(4001) },
    { image: { mime_type: "image/gif", data_base64: "AAAA" } },
    { reference: { product_id: "OFF_1", modality: "text" } },
  ])("rejects invalid body %j with 400", async (body) => {
    const answer = vi.fn();
    const response = await request(appWith(answer)).post("/api/v1/answer").send(body);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_QUERY");
    expect(answer).not.toHaveBeenCalled();
  });

  it("maps provider-not-configured to 503", async () => {
    const answer = vi.fn(async () => {
      throw new LlmError(503, "LLM_NOT_CONFIGURED", "Groq is not configured.");
    });
    const response = await request(appWith(answer)).post("/api/v1/answer").send(validBody);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("LLM_NOT_CONFIGURED");
  });

  it("maps rate limits to 429 with Retry-After", async () => {
    const answer = vi.fn(async () => {
      throw new LlmError(429, "LLM_RATE_LIMITED", "quota", 30);
    });
    const response = await request(appWith(answer)).post("/api/v1/answer").send(validBody);
    expect(response.status).toBe(429);
    expect(response.headers["retry-after"]).toBe("30");
    expect(response.body.error.code).toBe("LLM_RATE_LIMITED");
  });

  it("maps provider timeout to 504 and upstream failure to 502", async () => {
    for (const [status, code] of [
      [504, "LLM_TIMEOUT"],
      [502, "LLM_PROVIDER_ERROR"],
      [502, "LLM_AUTH_FAILED"],
    ] as const) {
      const answer = vi.fn(async () => {
        throw new LlmError(status, code, "provider problem");
      });
      const response = await request(appWith(answer)).post("/api/v1/answer").send(validBody);
      expect(response.status).toBe(status);
      expect(response.body.error.code).toBe(code);
    }
  });

  it("propagates retrieval errors with their status", async () => {
    const answer = vi.fn(async () => {
      throw new RetrievalError(503, "POSTGRES_UNAVAILABLE", "down");
    });
    const response = await request(appWith(answer)).post("/api/v1/answer").send(validBody);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("POSTGRES_UNAVAILABLE");
  });

  it("returns 500 for unexpected internal errors without leaking details", async () => {
    const answer = vi.fn(async () => {
      throw new Error("secret internals gsk_should_not_leak");
    });
    const response = await request(appWith(answer)).post("/api/v1/answer").send(validBody);
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("gsk_should_not_leak");
    expect(response.body.error.code).toBe("INTERNAL_SERVER_ERROR");
  });

  it("never exposes API keys or evidence packets in responses", async () => {
    const answer = vi.fn(async () => answerResponse("answered"));
    const response = await request(appWith(answer)).post("/api/v1/answer").send(validBody);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain("gsk_");
    expect(serialized).not.toContain("api_key");
    expect(serialized).not.toContain("EvidenceContextPacket");
  });

  it("keeps /api/v1/retrieval registered and independent", async () => {
    const retrievalService = {
      retrieve: vi.fn(async () => {
        throw new RetrievalError(503, "POSTGRES_UNAVAILABLE", "down");
      }),
    };
    const answer = vi.fn(async () => answerResponse("answered"));
    const app = createApp({
      logger: pino({ level: "silent" }),
      retrievalService,
      answerService: { answer },
    });
    const retrieval = await request(app).post("/api/v1/retrieval").send(validBody);
    expect(retrieval.status).toBe(503);
    expect(retrieval.body.error.code).toBe("POSTGRES_UNAVAILABLE");
    expect(answer).not.toHaveBeenCalled();
  });
});
