import type { EvidenceContextPacket } from "./types.js";
import type { ClaimViolation, ModelClaim, ValidatedClaim } from "./schemas.js";

/**
 * Structural grounding check: every claim must reference a retrieved candidate
 * and cite at least one source ID that actually exists in that candidate's
 * provenance list. This verifies referential integrity only — it does NOT
 * prove the claim text is semantically entailed by the cited evidence.
 */
export function validateClaims(
  claims: ModelClaim[],
  packet: EvidenceContextPacket,
): { valid: ValidatedClaim[]; violations: ClaimViolation[] } {
  const candidates = new Map(packet.candidates.map((c) => [c.product_id, c]));
  const valid: ValidatedClaim[] = [];
  const violations: ClaimViolation[] = [];

  claims.forEach((claim, claim_index) => {
    const reasons: string[] = [];
    const candidate = candidates.get(claim.product_id);
    if (!candidate) {
      reasons.push("unknown_product_id");
    }
    const sourceIds = [...new Set(claim.source_ids)];
    if (sourceIds.length === 0) {
      reasons.push("missing_source_ids");
    } else if (candidate) {
      const known = new Set(candidate.sources.map((s) => s.id));
      for (const id of sourceIds) {
        if (!known.has(id)) reasons.push(`unknown_source_id:${id}`);
      }
    }
    if (reasons.length > 0) {
      violations.push({
        claim_index,
        text: claim.text.slice(0, 200),
        product_id: claim.product_id,
        reasons,
      });
      return;
    }
    const byId = new Map(candidate!.sources.map((s) => [s.id, s]));
    valid.push({
      text: claim.text,
      product_id: claim.product_id,
      source_ids: sourceIds,
      sources: sourceIds
        .map((id) => byId.get(id))
        .filter((s): s is NonNullable<typeof s> => s !== undefined),
    });
  });

  return { valid, violations };
}
