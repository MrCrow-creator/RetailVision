import type { AnswerResponse } from "../services/api";

export type AnswerTheme = "dark" | "light";

const statusStyles: Record<AnswerResponse["status"], { dark: string; light: string }> = {
  answered: {
    dark: "border-emerald-300/25 bg-emerald-300/10 text-emerald-200",
    light: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  partial: {
    dark: "border-amber-300/25 bg-amber-300/10 text-amber-200",
    light: "border-amber-200 bg-amber-50 text-amber-700",
  },
  insufficient_evidence: {
    dark: "border-sky-300/25 bg-sky-300/10 text-sky-200",
    light: "border-sky-200 bg-sky-50 text-sky-700",
  },
  grounding_failed: {
    dark: "border-rose-300/25 bg-rose-300/5 text-rose-200",
    light: "border-rose-200 bg-rose-50 text-rose-700",
  },
};

const statusLabels: Record<AnswerResponse["status"], string> = {
  answered: "Answered",
  partial: "Partial answer",
  insufficient_evidence: "Insufficient evidence",
  grounding_failed: "Answer not verified",
};

const modeLabels: Record<AnswerResponse["retrieval"]["mode"], string> = {
  text: "text query",
  image: "image query",
  combined: "image + text",
  reference: "catalog reference",
};

interface Palette {
  badgeMeta: string;
  noticeBox: string;
  noticePartial: string;
  noticeImage: string;
  claimCard: string;
  claimText: string;
  productId: string;
  sourceChip: string;
  detailsBox: string;
  detailsText: string;
  coverage: string;
  coverageValue: string;
  warningChip: string;
  disclaimer: string;
}

const palettes: Record<AnswerTheme, Palette> = {
  dark: {
    badgeMeta: "text-white/35",
    noticeBox: "border-sky-300/15 bg-sky-300/5 text-sky-100/80",
    noticePartial: "border-amber-300/15 bg-amber-300/5 text-amber-100/80",
    noticeImage: "border-cyan-300/10 bg-cyan-300/5 text-cyan-100/70",
    claimCard: "border-white/[0.07] bg-white/[0.02]",
    claimText: "text-white/85",
    productId: "bg-white/[0.05] text-cyan-200/80",
    sourceChip: "border-white/10 text-white/40",
    detailsBox: "border-white/[0.06] bg-black/10",
    detailsText: "text-white/50",
    coverage: "text-white/40",
    coverageValue: "text-white/60",
    warningChip: "border-amber-300/15 bg-amber-300/5 text-amber-200/70",
    disclaimer: "text-white/30",
  },
  light: {
    badgeMeta: "text-slate-400",
    noticeBox: "border-sky-200 bg-sky-50 text-sky-800",
    noticePartial: "border-amber-200 bg-amber-50 text-amber-800",
    noticeImage: "border-cyan-200 bg-cyan-50 text-cyan-800",
    claimCard: "border-slate-200 bg-white shadow-sm",
    claimText: "text-slate-700",
    productId: "bg-cyan-50 text-cyan-700",
    sourceChip: "border-slate-200 text-slate-400",
    detailsBox: "border-slate-200 bg-slate-50",
    detailsText: "text-slate-500",
    coverage: "text-slate-400",
    coverageValue: "text-slate-600",
    warningChip: "border-amber-200 bg-amber-50 text-amber-700",
    disclaimer: "text-slate-400",
  },
};

export function AnswerResult({
  result,
  theme = "dark",
}: {
  result: AnswerResponse;
  theme?: AnswerTheme;
}) {
  const p = palettes[theme];
  const badge = statusStyles[result.status][theme];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${badge}`}>
          {statusLabels[result.status]}
        </span>
        <span className={`text-xs ${p.badgeMeta}`}>
          {modeLabels[result.retrieval.mode]} · retrieval: {result.retrieval.status} · provider:{" "}
          {result.provider.name}
          {result.provider.model ? `/${result.provider.model}` : ""} · claims{" "}
          {result.grounding.valid_claims}/{result.grounding.generated_claims} verified
        </span>
      </div>

      {result.status === "insufficient_evidence" && (
        <p className={`rounded-xl border px-4 py-3 text-sm leading-6 ${p.noticeBox}`}>
          The system could not find enough retrieved evidence to answer this question. Try
          rephrasing, or use a catalog product reference.
        </p>
      )}

      {result.status === "grounding_failed" && (
        <p className={`rounded-xl border px-4 py-3 text-sm leading-6 ${p.noticeBox}`}>
          The generated answer could not be verified against retrieved evidence, so no claims are
          shown. This does not necessarily mean no matching products exist.
        </p>
      )}

      {result.status === "partial" && (
        <p className={`rounded-xl border px-4 py-3 text-sm leading-6 ${p.noticePartial}`}>
          Some generated claims were filtered out during grounding validation; only verified claims
          are shown below.
        </p>
      )}

      {result.retrieval.mode !== "text" && (
        <p className={`rounded-xl border px-4 py-2 text-xs leading-5 ${p.noticeImage}`}>
          Image similarity ranks catalog candidates only — it is not product identification or
          recognition accuracy.
        </p>
      )}

      {result.claims.length > 0 && (
        <ul className="space-y-3">
          {result.claims.map((claim, index) => (
            <li
              key={`${claim.product_id}-${index}`}
              className={`rounded-xl border px-4 py-3 ${p.claimCard}`}
            >
              <p className={`text-sm leading-6 ${p.claimText}`}>{claim.text}</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className={`rounded-md px-2 py-0.5 font-mono text-[0.65rem] ${p.productId}`}>
                  {claim.product_id}
                </span>
                {claim.sources.map((source) => (
                  <span
                    key={`${source.system}:${source.record}:${source.id}`}
                    className={`rounded-md border px-2 py-0.5 font-mono text-[0.6rem] ${p.sourceChip}`}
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
        <details className={`rounded-xl border px-4 py-3 ${p.detailsBox}`}>
          <summary className={`cursor-pointer text-xs font-medium ${p.detailsText}`}>
            {result.grounding.rejected_claims} claim(s) rejected by grounding validation
          </summary>
          <ul className={`mt-2 space-y-1 text-xs ${p.coverage}`}>
            {result.grounding.violations.map((violation) => (
              <li key={violation.claim_index}>
                <span className={`font-mono ${p.coverageValue}`}>{violation.product_id}</span> —{" "}
                {violation.reasons.join(", ")}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className={`grid gap-2 text-xs sm:grid-cols-2 ${p.coverage}`}>
        <p>
          Coverage:{" "}
          <span className={`font-mono ${p.coverageValue}`}>
            {result.coverage.text_vectors}/{result.coverage.products} text ·{" "}
            {result.coverage.image_vectors}/
            {result.coverage.image_pending + result.coverage.image_vectors} image vectors
          </span>
        </p>
        <p>
          Scope products:{" "}
          <span className={`font-mono ${p.coverageValue}`}>{result.coverage.scope_products}</span>
          {result.provider.usage && (
            <>
              {" "}
              · tokens:{" "}
              <span className={`font-mono ${p.coverageValue}`}>
                {result.provider.usage.total_tokens}
              </span>
            </>
          )}
        </p>
      </div>

      {result.warnings.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {result.warnings.map((warning) => (
            <span
              key={warning}
              className={`rounded-md border px-2 py-1 font-mono text-[0.6rem] ${p.warningChip}`}
            >
              {warning}
            </span>
          ))}
        </div>
      )}

      <p className={`text-[0.65rem] leading-5 ${p.disclaimer}`}>
        Retail stock, prices and promotions are synthetic snapshot data. Source references are
        verified structurally; semantic entailment is not guaranteed.
      </p>
    </div>
  );
}
