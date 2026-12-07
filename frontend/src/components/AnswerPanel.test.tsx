import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnswerPanel } from "./AnswerPanel";
import type { AnswerResponse } from "../services/api";

const requestId = "3f8b2c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f";

function answerResponse(status: AnswerResponse["status"]): AnswerResponse {
  const hasClaims = status === "answered" || status === "partial";
  return {
    request_id: requestId,
    status,
    answer: hasClaims ? "- Validated claim text" : null,
    claims: hasClaims
      ? [
          {
            text: "Validated claim text",
            product_id: "OFF_0011110605870",
            source_ids: ["products:OFF_0011110605870"],
            sources: [
              {
                system: "postgresql",
                record: "products",
                id: "products:OFF_0011110605870",
              },
              {
                system: "neo4j",
                record: "SUPPLIES",
                id: "edge-1",
              },
            ],
          },
        ]
      : [],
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
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      finish_reason: "stop",
    },
    grounding: {
      generated_claims: hasClaims ? 2 : 0,
      valid_claims: hasClaims ? 1 : 0,
      rejected_claims: status === "partial" ? 1 : status === "grounding_failed" ? 2 : 0,
      violations:
        status === "partial" || status === "grounding_failed"
          ? [
              {
                claim_index: 1,
                text: "Bad claim",
                product_id: "OFF_9999999999999",
                reasons: ["unknown_product_id"],
              },
            ]
          : [],
      semantic_entailment_verified: false,
    },
  };
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function errorResponse(status: number, code: string, message: string, retry?: string) {
  return jsonResponse(status, {
    status: "error",
    error: { code, message, ...(retry ? { retry_not_before: retry } : {}) },
  });
}

function mockFetchOnce(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(handler(String(input), init)),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function ask(query = "is the bison in stock?") {
  fireEvent.change(screen.getByLabelText("Retail question"), {
    target: { value: query },
  });
  fireEvent.click(screen.getByRole("button", { name: /ask/i }));
}

describe("AnswerPanel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders a successful grounded answer with claims, sources and warnings", async () => {
    const fetchMock = mockFetchOnce(async (url) =>
      url.endsWith("/answer")
        ? jsonResponse(200, answerResponse("answered"))
        : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);
    ask();

    expect(await screen.findByText("Answered")).toBeInTheDocument();
    expect(screen.getByText("Validated claim text")).toBeInTheDocument();
    expect(screen.getByText("OFF_0011110605870")).toBeInTheDocument();
    expect(screen.getByText("postgresql:products")).toBeInTheDocument();
    expect(screen.getByText("neo4j:SUPPLIES")).toBeInTheDocument();
    expect(screen.getByText("RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA")).toBeInTheDocument();
    expect(screen.getByText(/synthetic snapshot data/i)).toBeInTheDocument();

    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/answer"));
    expect(call).toBeDefined();
    const init = call![1] as RequestInit | undefined;
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toMatchObject({ text: "is the bison in stock?" });
  });

  it("renders partial answers with the filtering notice", async () => {
    mockFetchOnce(async (url) =>
      url.endsWith("/answer")
        ? jsonResponse(200, answerResponse("partial"))
        : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);
    ask();

    expect(await screen.findByText("Partial answer")).toBeInTheDocument();
    expect(screen.getByText(/filtered out during grounding/i)).toBeInTheDocument();
    expect(screen.getByText(/rejected by grounding validation/i)).toBeInTheDocument();
  });

  it("renders insufficient_evidence without claims", async () => {
    mockFetchOnce(async (url) =>
      url.endsWith("/answer")
        ? jsonResponse(200, answerResponse("insufficient_evidence"))
        : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);
    ask();

    expect(await screen.findByText("Insufficient evidence")).toBeInTheDocument();
    expect(screen.getByText(/could not find enough retrieved evidence/i)).toBeInTheDocument();
  });

  it("renders grounding_failed safely without unsupported claims", async () => {
    mockFetchOnce(async (url) =>
      url.endsWith("/answer")
        ? jsonResponse(200, answerResponse("grounding_failed"))
        : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);
    ask();

    expect(await screen.findByText("Answer not verified")).toBeInTheDocument();
    expect(screen.getByText(/could not be verified/i)).toBeInTheDocument();
    expect(screen.queryByText("Validated claim text")).not.toBeInTheDocument();
    expect(screen.queryByText("Bad claim")).not.toBeInTheDocument();
  });

  it("shows a provider-not-configured message for 503 LLM_NOT_CONFIGURED", async () => {
    mockFetchOnce(async (url) =>
      url.endsWith("/answer")
        ? errorResponse(503, "LLM_NOT_CONFIGURED", "Groq is not configured")
        : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);
    ask();

    expect(await screen.findByText(/not configured on the server/i)).toBeInTheDocument();
    expect(screen.getByText("LLM_NOT_CONFIGURED")).toBeInTheDocument();
  });

  it("shows a rate-limit message for 429", async () => {
    mockFetchOnce(async (url) =>
      url.endsWith("/answer")
        ? errorResponse(429, "LLM_RATE_LIMITED", "quota", "2026-12-08T08:00:00Z")
        : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);
    ask();

    expect(await screen.findByText(/rate limit was reached/i)).toBeInTheDocument();
  });

  it("shows embedding cooldown messaging", async () => {
    mockFetchOnce(async (url) =>
      url.endsWith("/answer")
        ? errorResponse(429, "EMBEDDING_COOLDOWN", "paused", "2026-12-08T08:00:00Z")
        : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);
    ask();

    expect(await screen.findByText(/paused by provider quota/i)).toBeInTheDocument();
    expect(screen.getByText(/2026-12-08T08:00:00Z/)).toBeInTheDocument();
  });

  it("shows a network failure message when fetch rejects", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    render(<AnswerPanel />);
    ask();

    expect(await screen.findByText(/could not reach the backend/i)).toBeInTheDocument();
  });

  it("shows a loading state and prevents duplicate submissions", async () => {
    let resolveAnswer: ((value: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      resolveAnswer = resolve;
    });
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      return String(input).endsWith("/answer") ? pending : Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AnswerPanel />);
    const input = screen.getByLabelText("Retail question");
    fireEvent.change(input, { target: { value: "test query" } });
    const button = screen.getByRole("button", { name: /ask/i });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(await screen.findByText(/retrieving evidence/i)).toBeInTheDocument();
    expect(button).toBeDisabled();
    const answerCalls = fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/answer"));
    expect(answerCalls).toHaveLength(1);

    resolveAnswer?.(jsonResponse(200, answerResponse("answered")));
    expect(await screen.findByText("Answered")).toBeInTheDocument();
    expect(button).toBeEnabled();
  });

  it("does not submit empty queries", () => {
    const fetchMock = mockFetchOnce(async () => jsonResponse(404, {}));
    render(<AnswerPanel />);
    const button = screen.getByRole("button", { name: /ask/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/answer")),
    ).toHaveLength(0);
  });

  function imageResponse(mode: "image" | "combined") {
    const base = answerResponse("answered");
    return { ...base, retrieval: { ...base.retrieval, mode } };
  }

  it("uploads a PNG and submits an image-only query", async () => {
    const fetchMock = mockFetchOnce(async (url) =>
      url.endsWith("/answer") ? jsonResponse(200, imageResponse("image")) : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const file = new File([pngBytes], "shelf-product.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Product image"), {
      target: { files: [file] },
    });

    expect(await screen.findByAltText(/shelf-product\.png/)).toBeInTheDocument();
    expect(screen.getByText(/only query/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /ask/i }));

    expect(await screen.findByText(/image query/)).toBeInTheDocument();
    expect(screen.getByText(/not product identification/i)).toBeInTheDocument();

    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/answer"));
    const init = call![1] as RequestInit | undefined;
    const sent = JSON.parse(String(init?.body));
    expect(sent.text).toBeUndefined();
    expect(sent.image.mime_type).toBe("image/png");
    expect(sent.image.data_base64.length).toBeGreaterThan(0);
  });

  it("submits image plus optional text as a combined query", async () => {
    const fetchMock = mockFetchOnce(async (url) =>
      url.endsWith("/answer")
        ? jsonResponse(200, imageResponse("combined"))
        : jsonResponse(404, {}),
    );
    render(<AnswerPanel />);

    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "photo.jpg", {
      type: "image/jpeg",
    });
    fireEvent.change(screen.getByLabelText("Product image"), {
      target: { files: [file] },
    });
    await screen.findByAltText(/photo\.jpg/);

    fireEvent.change(screen.getByLabelText("Retail question"), {
      target: { value: "is this in stock?" },
    });
    fireEvent.click(screen.getByRole("button", { name: /ask/i }));

    expect(await screen.findByText(/image \+ text/)).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/answer"));
    const init = call![1] as RequestInit | undefined;
    const sent = JSON.parse(String(init?.body));
    expect(sent.text).toBe("is this in stock?");
    expect(sent.image.mime_type).toBe("image/jpeg");
  });

  it("rejects unsupported image types without calling the API", async () => {
    const fetchMock = mockFetchOnce(async () => jsonResponse(404, {}));
    render(<AnswerPanel />);

    const file = new File([new Uint8Array([0])], "anim.gif", { type: "image/gif" });
    fireEvent.change(screen.getByLabelText("Product image"), {
      target: { files: [file] },
    });

    expect(await screen.findByText(/unsupported image type/i)).toBeInTheDocument();
    expect(screen.getByText("INVALID_IMAGE")).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/answer")),
    ).toHaveLength(0);
  });

  it("removes a selected image and disables submit when nothing remains", async () => {
    mockFetchOnce(async () => jsonResponse(404, {}));
    render(<AnswerPanel />);

    const file = new File([new Uint8Array([0x89, 0x50])], "p.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Product image"), {
      target: { files: [file] },
    });
    await screen.findByAltText(/p\.png/);

    fireEvent.click(screen.getByRole("button", { name: /remove image/i }));
    expect(screen.queryByAltText(/p\.png/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /ask/i })).toBeDisabled();
  });
});
