import { useState, type FormEvent } from "react";
import { answerQuery, ApiError, type AnswerResponse } from "../services/api";

type Phase =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "done"; result: AnswerResponse }
  | { kind: "error"; code: string; message: string };

const statusStyles: Record<AnswerResponse["status"], string> = {
  answered: "border-emerald-300/25 bg-emerald-300/10 text-emerald-200",
  partial: "border-amber-300/25 bg-amber-300/10 text-amber-200",
  insufficient_evidence: "border-sky-300/25 bg-sky-300/10 text-sky-200",
  grounding_failed: "border-rose-300/25 bg-rose-300/10 text-rose-200",
};

const statusLabels: Record<AnswerResponse["status"], string> = {
  answered: "Answered",
  partial: "Partial answer",
  insufficient_evidence: "Insufficient evidence",
  grounding_failed: "Answer not verified",
};

function errorMessage(error: unknown): { code: string; message: string } {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "LLM_NOT_CONFIGURED":
        return {
          code: error.code,
          message:
            "Answer generation is not configured on the server (missing provider credentials). Retrieval still works.",
        };
      case "LLM_RATE_LIMITED":
        return {
          code: error.code,
          message: "The answer provider rate limit was reached. Please wait and try again.",
        };
      case "LLM_TIMEOUT":
        return { code: error.code, message: "The answer provider timed out. Please try again." };
      case "EMBEDDING_COOLDOWN":
        return {
          code: error.code,
          message: `Fresh query embeddings are paused by provider quota${error.retryNotBefore ? ` until ${error.retryNotBefore}` : ""}. Catalog reference queries still work.`,
        };
      case "REQUEST_TIMEOUT":
        return { code: error.code, message: "The request timed out. Please try again." };
      case "NETWORK_ERROR":
        return {
          code: error.code,
          message: "Could not reach the backend. Check that services are running.",
        };
      case "INVALID_QUERY":
        return { code: error.code, message: error.message };
      default:
        return {
          code: error.code,
          message: "The answer service is temporarily unavailable. Please try again.",
        };
    }
  }
  return { code: "UNKNOWN", message: "An unexpected error occurred." };
}

export function AnswerPanel() {
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if (!text || phase.kind === "loading") return;
    setPhase({ kind: "loading" });
    try {
      const result = await answerQuery({ text, top_k: 5 });
      setPhase({ kind: "done", result });
    } catch (error) {
      setPhase({ kind: "error", ...errorMessage(error) });
    }
  }

  const loading = phase.kind === "loading";

  return (
    <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-5 backdrop-blur-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[0.68rem] font-semibold uppercase tracking-[0.24em] text-cyan-300/70">
            Grounded answer
          </p>
          <h2 className="mt-1 text-lg font-semibold text-white">Ask a retail question</h2>
        </div>
        <span className="font-mono text-[0.65rem] uppercase tracking-wider text-white/30">
          POST /api/v1/answer
        </span>
      </div>

      <form onSubmit={onSubmit} className="mt-4 flex flex-col gap-3 sm:flex-row">
        <input
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="e.g. Is the bison product in stock, and what does it cost?"
          aria-label="Retail question"
          className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/30 px-4 py-2.5 text-sm text-white placeholder:text-white/25 focus:border-cyan-300/40 focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading || !query.trim()}
          className="rounded-xl border border-cyan-300/25 bg-cyan-300/10 px-5 py-2.5 text-sm font-semibold text-cyan-200 transition hover:bg-cyan-300/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {loading ? "Generating…" : "Ask"}
        </button>
      </form>

      {phase.kind === "loading" && (
        <p className="mt-4 flex items-center gap-2 text-sm text-white/50" role="status">
          <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-300" />
          Retrieving evidence and generating a grounded answer…
        </p>
      )}

      {phase.kind === "error" && (
        <div className="mt-4 rounded-xl border border-rose-300/20 bg-rose-300/5 px-4 py-3">
          <p className="text-sm font-medium text-rose-200">{phase.message}</p>
          <p className="mt-1 font-mono text-[0.65rem] text-white/35">{phase.code}</p>
        </div>
      )}

      {phase.kind === "done" && <AnswerResult result={phase.result} />}
    </section>
  );
}

function AnswerResult({ result }: { result: AnswerResponse }) {
  return (
    <div className="mt-5 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded-full border px-3 py-1 text-xs font-semibold ${statusStyles[result.status]}`}
        >
          {statusLabels[result.status]}
        </span>
        <span className="font-mono text-[0.65rem] text-white/35">
          retrieval: {result.retrieval.status} · provider: {result.provider.name}
          {result.provider.model ? `/${result.provider.model}` : ""} · claims{" "}
          {result.grounding.valid_claims}/{result.grounding.generated_claims} verified
        </span>
      </div>

      {result.status === "insufficient_evidence" && (
        <p className="rounded-xl border border-sky-300/15 bg-sky-300/5 px-4 py-3 text-sm leading-6 text-sky-100/80">
          The system could not find enough retrieved evidence to answer this question. Try
          rephrasing, or use a catalog product reference.
        </p>
      )}

      {result.status === "grounding_failed" && (
        <p className="rounded-xl border border-rose-300/15 bg-rose-300/5 px-4 py-3 text-sm leading-6 text-rose-100/80">
          The generated answer could not be verified against retrieved evidence, so no claims are
          shown. This does not necessarily mean no matching products exist.
        </p>
      )}

      {result.status === "partial" && (
        <p className="rounded-xl border border-amber-300/15 bg-amber-300/5 px-4 py-3 text-sm leading-6 text-amber-100/80">
          Some generated claims were filtered out during grounding validation; only verified claims
          are shown below.
        </p>
      )}

      {result.claims.length > 0 && (
        <ul className="space-y-3">
          {result.claims.map((claim, index) => (
            <li
              key={`${claim.product_id}-${index}`}
              className="rounded-xl border border-white/[0.07] bg-black/20 px-4 py-3"
            >
              <p className="text-sm leading-6 text-white/85">{claim.text}</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="rounded-md bg-white/[0.05] px-2 py-0.5 font-mono text-[0.65rem] text-cyan-200/80">
                  {claim.product_id}
                </span>
                {claim.sources.map((source) => (
                  <span
                    key={`${source.system}:${source.record}:${source.id}`}
                    className="rounded-md border border-white/10 px-2 py-0.5 font-mono text-[0.6rem] text-white/40"
                    title={source.id}
                  >
                    {source.system}:{source.record}
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}

      {result.grounding.violations.length > 0 && (
        <details className="rounded-xl border border-white/[0.06] bg-black/10 px-4 py-3">
          <summary className="cursor-pointer text-xs font-medium text-white/50">
            {result.grounding.rejected_claims} claim(s) rejected by grounding validation
          </summary>
          <ul className="mt-2 space-y-1 text-xs text-white/40">
            {result.grounding.violations.map((violation) => (
              <li key={violation.claim_index}>
                <span className="font-mono text-white/50">{violation.product_id}</span> —{" "}
                {violation.reasons.join(", ")}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="grid gap-2 text-xs text-white/40 sm:grid-cols-2">
        <p>
          Coverage:{" "}
          <span className="font-mono text-white/60">
            {result.coverage.text_vectors}/{result.coverage.products} text ·{" "}
            {result.coverage.image_vectors}/
            {result.coverage.image_pending + result.coverage.image_vectors} image vectors
          </span>
        </p>
        <p>
          Scope products:{" "}
          <span className="font-mono text-white/60">{result.coverage.scope_products}</span>
          {result.provider.usage && (
            <>
              {" "}
              · tokens:{" "}
              <span className="font-mono text-white/60">{result.provider.usage.total_tokens}</span>
            </>
          )}
        </p>
      </div>

      {result.warnings.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {result.warnings.map((warning) => (
            <span
              key={warning}
              className="rounded-md border border-amber-300/15 bg-amber-300/5 px-2 py-1 font-mono text-[0.6rem] text-amber-200/70"
            >
              {warning}
            </span>
          ))}
        </div>
      )}

      <p className="text-[0.65rem] leading-5 text-white/30">
        Retail stock, prices and promotions are synthetic snapshot data. Source references are
        verified structurally; semantic entailment is not guaranteed.
      </p>
    </div>
  );
}
