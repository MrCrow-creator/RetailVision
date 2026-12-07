import type { RetrievalResponse } from "../retrieval/schemas.js";
import {
  EVIDENCE_CONTEXT_VERSION,
  type CandidateEvidence,
  type EvidenceContextOptions,
  type EvidenceContextPacket,
  type RetrievalCandidate,
} from "./types.js";

const DEFAULT_MAX_CANDIDATES = 5;
const DEFAULT_MAX_RELATIONSHIPS = 10;
const DEFAULT_MAX_RETAIL = 5;
const DEFAULT_MAX_SERIALIZED_BYTES = 131_072;

function limit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function toCandidateEvidence(
  candidate: RetrievalCandidate,
  maxRelationships: number,
  maxRetail: number,
): CandidateEvidence {
  const relationships = candidate.relationships.slice(0, maxRelationships);
  const retail = candidate.retail.slice(0, maxRetail).map((row) => ({
    ...row,
    stock_interpretation:
      row.stock === null ? ("unknown_not_out_of_stock" as const) : ("snapshot_value" as const),
  }));
  return {
    product_id: candidate.product_id,
    rank: candidate.rank,
    ranking: {
      score: candidate.ranking_score,
      method: candidate.ranking_method,
      interpretation: "ordinal_retrieval_support_not_a_probability",
    },
    embedding_availability: candidate.embedding_availability,
    vector_evidence: candidate.vector_evidence,
    product: candidate.product,
    retail,
    retail_truncated: candidate.retail.length > retail.length,
    supplier: candidate.supplier,
    supplier_status: candidate.supplier ? "reported" : "unavailable_unknown",
    relationships,
    relationships_truncated: candidate.relationships.length > relationships.length,
    missing_data: candidate.missing_data,
    sources: candidate.sources,
  };
}

/**
 * Deterministically converts a Milestone 6 RetrievalResponse into a compact,
 * provenance-preserving evidence packet for downstream LLM answer generation.
 * Pure function: no I/O, no provider calls, no mutation of the input.
 */
export function buildEvidenceContext(
  response: RetrievalResponse,
  options: EvidenceContextOptions = {},
): EvidenceContextPacket {
  const maxCandidates = limit(options.maxCandidates, DEFAULT_MAX_CANDIDATES);
  const maxRelationships = limit(options.maxRelationshipsPerCandidate, DEFAULT_MAX_RELATIONSHIPS);
  const maxRetail = limit(options.maxRetailPlacementsPerCandidate, DEFAULT_MAX_RETAIL);
  const maxBytes = limit(options.maxSerializedBytes, DEFAULT_MAX_SERIALIZED_BYTES);

  const limited = response.candidates.slice(0, maxCandidates);
  const candidates = limited.map((candidate) =>
    toCandidateEvidence(candidate, maxRelationships, maxRetail),
  );

  const relationshipsTruncated = candidates
    .filter((candidate) => candidate.relationships_truncated)
    .map((candidate) => candidate.product_id);
  const retailTruncated = candidates
    .filter((candidate) => candidate.retail_truncated)
    .map((candidate) => candidate.product_id);

  const packet: EvidenceContextPacket = {
    context_version: EVIDENCE_CONTEXT_VERSION,
    request_id: response.request_id,
    retrieval: {
      status: response.status,
      query: response.query,
      snapshot: response.snapshot,
      coverage: response.coverage,
      filters: response.filters,
      source_status: response.source_status,
      warnings: response.warnings,
    },
    grounding: {
      synthetic_retail_data: true,
      required_warning: "RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA",
      similarity_is_not_recognition_accuracy: true,
      missing_fields_mean: "unknown_never_negative_facts",
    },
    candidates,
    truncation: {
      candidates: {
        limit: maxCandidates,
        available: response.candidates.length,
        returned: candidates.length,
        dropped: response.candidates.length - candidates.length,
      },
      relationships_per_candidate: {
        limit: maxRelationships,
        truncated_product_ids: relationshipsTruncated,
      },
      retail_placements_per_candidate: {
        limit: maxRetail,
        truncated_product_ids: retailTruncated,
      },
      serialized_bytes: {
        limit: maxBytes,
        actual: 0,
        candidates_dropped_for_size: 0,
      },
    },
  };

  let droppedForSize = 0;
  const serialized = () => JSON.stringify(packet).length;
  while (packet.candidates.length > 0 && serialized() > maxBytes) {
    packet.candidates.pop();
    droppedForSize += 1;
  }

  packet.truncation.candidates.returned = packet.candidates.length;
  packet.truncation.candidates.dropped = response.candidates.length - packet.candidates.length;
  packet.truncation.serialized_bytes = {
    limit: maxBytes,
    actual: serialized(),
    candidates_dropped_for_size: droppedForSize,
  };

  return packet;
}
