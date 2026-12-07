import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "./WorkspacePage";
import type { AnswerResponse } from "../services/api";

const requestId = "3f8b2c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f";

function answerResponse(status: AnswerResponse["status"] = "answered"): AnswerResponse {
  const hasClaims = status === "answered" || status === "partial";
  return {
    request_id: requestId,
    status,
    answer: hasClaims ? "- Validated claim" : null,
    claims: hasClaims
      ? [
          {
            text: "Validated claim",
            product_id: "OFF_0011110605870",
            source_ids: ["products:OFF_0011110605870"],
            sources: [
              { system: "postgresql", record: "products", id: "products:OFF_0011110605870" },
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
    warnings: ["RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA"],
    provider: {
      name: "groq",
      model: "openai/gpt-oss-120b",
      calls: 1,
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      finish_reason: "stop",
    },
    grounding: {
      generated_claims: hasClaims ? 1 : 0,
      valid_claims: hasClaims ? 1 : 0,
      rejected_claims: 0,
      violations: [],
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

function mockAnswer(body: unknown, httpStatus = 200) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    void init;
    return Promise.resolve(
      String(input).endsWith("/answer") ? jsonResponse(httpStatus, body) : jsonResponse(404, {}),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderWorkspace() {
  return render(
    <MemoryRouter>
      <WorkspacePage />
    </MemoryRouter>,
  );
}

function typeMessage(text: string) {
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: text } });
}

function pressEnter(keyboardKey = "Enter", shiftKey = false) {
  fireEvent.keyDown(screen.getByLabelText("Message"), { key: keyboardKey, shiftKey });
}

describe("WorkspacePage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the welcome state and navigation controls", () => {
    mockAnswer(answerResponse());
    renderWorkspace();
    expect(screen.getByText(/ask me anything about our products/i)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /^home$/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /new chat/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/suggested|in stock/i).length).toBeGreaterThan(0);
  });

  it("submits a text question on Enter and renders the assistant answer", async () => {
    const fetchMock = mockAnswer(answerResponse());
    renderWorkspace();
    typeMessage("is the bison in stock?");
    pressEnter();

    expect(await screen.findByText("is the bison in stock?")).toBeInTheDocument();
    expect(await screen.findByText("Validated claim")).toBeInTheDocument();
    expect(screen.getByText("OFF_0011110605870")).toBeInTheDocument();
    expect(screen.getByText("Answered")).toBeInTheDocument();
    expect(screen.getByText("RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA")).toBeInTheDocument();

    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/answer"));
    const init = call![1] as RequestInit | undefined;
    expect(JSON.parse(String(init?.body))).toMatchObject({ text: "is the bison in stock?" });
  });

  it("does not submit on Shift+Enter", () => {
    const fetchMock = mockAnswer(answerResponse());
    renderWorkspace();
    typeMessage("line one");
    pressEnter("Enter", true);
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/answer")),
    ).toHaveLength(0);
  });

  it("submits via a suggested prompt", async () => {
    mockAnswer(answerResponse());
    renderWorkspace();
    fireEvent.click(
      screen.getByRole("button", { name: /is this product in stock, and what does it cost/i }),
    );
    expect(await screen.findByText("Validated claim")).toBeInTheDocument();
  });

  it("blocks the image-similarity prompt when no image is attached", () => {
    const fetchMock = mockAnswer(answerResponse());
    renderWorkspace();
    fireEvent.click(screen.getByRole("button", { name: /find products similar to this image/i }));
    expect(screen.getByText("Upload a product image first.")).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/answer")),
    ).toHaveLength(0);
  });

  it("submits the image-similarity prompt with the attached image payload", async () => {
    const imageResult = answerResponse();
    imageResult.retrieval.mode = "image";
    const fetchMock = mockAnswer(imageResult);
    renderWorkspace();

    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "item.jpg", {
      type: "image/jpeg",
    });
    fireEvent.change(screen.getByLabelText("Attach product image"), {
      target: { files: [file] },
    });
    await screen.findByAltText(/Attachment: item\.jpg/);

    fireEvent.click(screen.getByRole("button", { name: /find products similar to this image/i }));

    expect(await screen.findByText("Validated claim")).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/answer"));
    const init = call![1] as RequestInit | undefined;
    const sent = JSON.parse(String(init?.body));
    expect(sent.text).toBe("Find products similar to this image");
    expect(sent.image.mime_type).toBe("image/jpeg");
    expect(sent.image.data_base64.length).toBeGreaterThan(0);
  });

  it("uploads an image and submits an image+text query", async () => {
    const imageResult = answerResponse();
    imageResult.retrieval.mode = "combined";
    const fetchMock = mockAnswer(imageResult);
    renderWorkspace();

    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "prod.png", {
      type: "image/png",
    });
    fireEvent.change(screen.getByLabelText("Attach product image"), {
      target: { files: [file] },
    });
    expect(await screen.findByAltText(/Attachment: prod\.png/)).toBeInTheDocument();

    typeMessage("what is this?");
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));

    expect(await screen.findByText("Validated claim")).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/answer"));
    const init = call![1] as RequestInit | undefined;
    const sent = JSON.parse(String(init?.body));
    expect(sent.text).toBe("what is this?");
    expect(sent.image.mime_type).toBe("image/png");
    expect(sent.image.data_base64.length).toBeGreaterThan(0);
    // Image-similarity disclaimer shown for non-text modes.
    expect(screen.getByText(/not product identification/i)).toBeInTheDocument();
  });

  it("renders insufficient_evidence and error states", async () => {
    mockAnswer(answerResponse("insufficient_evidence"));
    const { unmount } = renderWorkspace();
    typeMessage("unknown product?");
    pressEnter();
    expect(await screen.findByText("Insufficient evidence")).toBeInTheDocument();
    expect(screen.getByText(/could not find enough retrieved evidence/i)).toBeInTheDocument();
    unmount();

    vi.unstubAllGlobals();
    mockAnswer({ status: "error", error: { code: "LLM_NOT_CONFIGURED", message: "no key" } }, 503);
    renderWorkspace();
    typeMessage("again?");
    pressEnter();
    expect(await screen.findByText(/not configured on the server/i)).toBeInTheDocument();
    expect(screen.getByText("LLM_NOT_CONFIGURED")).toBeInTheDocument();
  });

  it("archives the conversation on New chat", async () => {
    mockAnswer(answerResponse());
    renderWorkspace();
    typeMessage("first question");
    pressEnter();
    expect(await screen.findByText("Validated claim")).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: /new chat/i })[0]!);
    expect(screen.queryByText("Validated claim")).not.toBeInTheDocument();
    expect(screen.getByText(/ask me anything about our products/i)).toBeInTheDocument();
    // Recent conversation appears in the sidebar.
    expect(screen.getByText("first question")).toBeInTheDocument();
  });
});
