import { describe, expect, it, vi } from "vitest";
import { createGroqProvider, GroqProvider } from "../src/answer/groq.js";
import { LlmError, type LlmProvider } from "../src/answer/llm.js";
import { env } from "../src/config/env.js";

const config = {
  apiKey: "gsk_test_secret",
  model: "openai/gpt-oss-120b",
  baseUrl: "https://api.groq.com/openai/v1",
  timeoutMs: 5000,
};

function completion(overrides: Record<string, unknown> = {}) {
  return {
    model: "openai/gpt-oss-120b",
    choices: [
      {
        message: { content: '{"answer":"42 units"}', refusal: null },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 },
    ...overrides,
  };
}

function okFetch(body: unknown = completion()) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function errorFetch(status: number, headers: Record<string, string> = {}) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ error: { message: "provider detail" } }), {
      status,
      headers,
    }),
  );
}

describe("GroqProvider configuration", () => {
  it("reports not configured without a key and never calls fetch", async () => {
    const fetcher = vi.fn();
    const provider = new GroqProvider({ ...config, apiKey: "  " }, fetcher);
    expect(provider.configured).toBe(false);
    expect(provider.name).toBe("groq");
    await expect(provider.generate({ user: "hi" })).rejects.toMatchObject({
      status: 503,
      code: "LLM_NOT_CONFIGURED",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is configured with a key and satisfies the vendor-neutral interface", () => {
    const provider: LlmProvider = createGroqProvider(config, okFetch());
    expect(provider.configured).toBe(true);
  });

  it("reads GROQ_* settings from the environment schema with safe defaults", () => {
    expect(env.GROQ_MODEL).toBeTruthy();
    expect(env.GROQ_BASE_URL).toBe("https://api.groq.com/openai/v1");
    expect(env.GROQ_TIMEOUT_MS).toBeGreaterThan(0);
  });
});

describe("GroqProvider.generate", () => {
  it("posts an OpenAI-compatible chat request and extracts text and usage", async () => {
    const fetcher = okFetch();
    const provider = createGroqProvider(config, fetcher);
    const result = await provider.generate({
      system: "Answer only from evidence.",
      user: "serialized packet",
      maxOutputTokens: 256,
    });
    expect(result.text).toBe('{"answer":"42 units"}');
    expect(result.model).toBe("openai/gpt-oss-120b");
    expect(result.usage).toEqual({ prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 });
    expect(result.finishReason).toBe("stop");
    expect(result.refusal).toBeNull();

    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe(config.model);
    expect(body.messages).toEqual([
      { role: "system", content: "Answer only from evidence." },
      { role: "user", content: "serialized packet" },
    ]);
    expect(body.max_completion_tokens).toBe(256);
    expect(body.response_format).toBeUndefined();
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer gsk_test_secret");
  });

  it("requests structured JSON output when jsonMode is set", async () => {
    const fetcher = okFetch();
    await createGroqProvider(config, fetcher).generate({ user: "q", jsonMode: true });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("omits the system message when none is provided", async () => {
    const fetcher = okFetch();
    await createGroqProvider(config, fetcher).generate({ user: "q" });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body.messages).toEqual([{ role: "user", content: "q" }]);
    expect(body.max_completion_tokens).toBe(4096);
  });

  it.each([
    [401, "LLM_AUTH_FAILED", 502],
    [403, "LLM_AUTH_FAILED", 502],
    [429, "LLM_RATE_LIMITED", 429],
    [500, "LLM_PROVIDER_ERROR", 502],
    [503, "LLM_PROVIDER_ERROR", 502],
    [400, "LLM_REQUEST_REJECTED", 502],
  ])("maps HTTP %i to %s", async (status, code, expected) => {
    const provider = createGroqProvider(config, errorFetch(status));
    await expect(provider.generate({ user: "q" })).rejects.toMatchObject({
      status: expected,
      code,
    });
  });

  it("surfaces Retry-After on rate limits", async () => {
    const provider = createGroqProvider(config, errorFetch(429, { "Retry-After": "17" }));
    await expect(provider.generate({ user: "q" })).rejects.toMatchObject({
      code: "LLM_RATE_LIMITED",
      retryAfterSeconds: 17,
    });
  });

  it("maps timeouts to LLM_TIMEOUT", async () => {
    const timeout = new DOMException("The operation timed out", "TimeoutError");
    const provider = createGroqProvider(config, vi.fn().mockRejectedValue(timeout));
    await expect(provider.generate({ user: "q" })).rejects.toMatchObject({
      status: 504,
      code: "LLM_TIMEOUT",
    });
  });

  it("maps network failures to LLM_UNAVAILABLE", async () => {
    const provider = createGroqProvider(
      config,
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );
    await expect(provider.generate({ user: "q" })).rejects.toMatchObject({
      status: 503,
      code: "LLM_UNAVAILABLE",
    });
  });

  it("rejects malformed JSON bodies", async () => {
    const provider = createGroqProvider(
      config,
      vi.fn().mockResolvedValue(new Response("not json", { status: 200 })),
    );
    await expect(provider.generate({ user: "q" })).rejects.toMatchObject({
      code: "LLM_MALFORMED_RESPONSE",
    });
  });

  it("rejects contract-violating responses", async () => {
    const provider = createGroqProvider(config, okFetch({ choices: [] }));
    await expect(provider.generate({ user: "q" })).rejects.toMatchObject({
      code: "LLM_MALFORMED_RESPONSE",
    });
  });

  it("rejects empty completions", async () => {
    const provider = createGroqProvider(
      config,
      okFetch(completion({ choices: [{ message: { content: null }, finish_reason: "stop" }] })),
    );
    await expect(provider.generate({ user: "q" })).rejects.toMatchObject({
      code: "LLM_EMPTY_COMPLETION",
    });
  });

  it("surfaces refusals and incomplete finish reasons without hiding them", async () => {
    const refused = createGroqProvider(
      config,
      okFetch(
        completion({
          choices: [
            {
              message: { content: null, refusal: "I cannot help with that." },
              finish_reason: "content_filter",
            },
          ],
        }),
      ),
    );
    const refusalResult = await refused.generate({ user: "q" });
    expect(refusalResult.refusal).toBe("I cannot help with that.");
    expect(refusalResult.finishReason).toBe("content_filter");
    expect(refusalResult.text).toBe("");

    const partial = createGroqProvider(
      config,
      okFetch(
        completion({
          choices: [
            {
              message: { content: '{"answer":"truncated', refusal: null },
              finish_reason: "length",
            },
          ],
        }),
      ),
    );
    const result = await partial.generate({ user: "q" });
    expect(result.finishReason).toBe("length");
    expect(result.text).toBe('{"answer":"truncated');
  });

  it("never exposes the API key in errors", async () => {
    const provider = createGroqProvider(config, errorFetch(401));
    const failure = await provider.generate({ user: "q" }).catch((e) => e);
    expect(failure).toBeInstanceOf(LlmError);
    expect(String(failure)).not.toContain(config.apiKey);
    expect(JSON.stringify(failure)).not.toContain(config.apiKey);
  });
});
