# Milestone 6: Multimodal Retrieval Pipeline

## Status

**Implemented and verified.** The unified retrieval API is live at `POST /api/v1/retrieval` on the Express orchestration backend. It accepts text-only, image-only, image-plus-text, and catalog-reference queries, searches Qdrant named vector slots, hydrates exact evidence from PostgreSQL, verifies relationships against Neo4j, and returns a fused, source-traceable response.

This run occurred on 7 December 2026, inside the persisted Gemini cooldown (retry-not-before **8 December 2026 08:00 UTC / 13:30 IST**). Fresh query embeddings were **not** generated; quota protection was verified live instead. All Milestone 1–5B work, datasets, checkpoints and vectors are unchanged.

## Request contract

`POST /api/v1/retrieval` accepts exactly one query shape (validated by `backend/src/retrieval/schemas.ts`):

| Mode      | Body                                                               | Embedding path                                            |
| --------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| Text      | `{ "text": "chocolate biscuits", "top_k": 5, "filters": {...} }`   | AI service `/embeddings/query` → text vector              |
| Image     | `{ "image": { "mime_type": "image/jpeg", "data_base64": "..." } }` | AI service → image vector; catalog cache reuse first      |
| Combined  | text + image together                                              | Both vectors; four search channels                        |
| Reference | `{ "reference": { "product_id": "OFF_...", "modality": "text" } }` | Existing stored vector; **zero provider calls by design** |

- `text`: 1–4000 characters after trimming. `image`: base64 JPEG/PNG up to 5 MiB decoded; the AI service re-validates pixels (single frame, MIME agreement, decompression limits) before any provider call.
- `top_k`: 1–20 (default 5). `min_similarity`: −1..1 cosine threshold (default 0).
- `filters`: optional `store_id` (`STORE_NNN`), `shelf_id` (`SHELF_NNN_NN`), `stock_status` (`any|low|in_stock|out_of_stock`), `active_promotions_only`. Store/shelf scope is validated against PostgreSQL before any vector work; a shelf outside the store or an unknown scope fails with 404/400.
- Empty bodies, blank text, oversized payloads (>8 MiB → 413), malformed JSON (→ 400), bad base64, unsupported MIME types, and mixed reference+content requests are rejected with `INVALID_QUERY` before any dependency is touched.

## Query processing (Phase 1)

`ai-service` exposes `POST /embeddings/query` (`app/api/routes/query_embeddings.py`, `app/embeddings/`). It:

- Normalizes text (`NFC`, whitespace collapse) and wraps it as `task: search result | query: ...` — deliberately different from the catalog `title: ... | text: ...` document format.
- Verifies image bytes locally (Pillow + OFF `verify_image`) and rejects animated/mislabeled/corrupt inputs with 422 `INVALID_IMAGE`.
- Resolves vectors in order: durable `query_cache.sqlite3` → catalog image cache (reuses a completed product image embedding for byte-identical images, no provider call) → Gemini, only when needed.
- **Enforces the persisted cooldown before any provider call**: `load_cooldown` merges `provider_cooldown.json` and reported deadlines in `embedding_generation.json`; a future deadline returns 429 `EMBEDDING_COOLDOWN` with `retry_not_before` and `Retry-After`. `QUERY_EMBEDDING_ALLOW_PROVIDER=false` disables provider calls entirely (cache/reference-only mode).
- Provider calls go through the existing `Gemini` client inside the shared `single_run` data-dir lock, with `persist_cooldown()` first; results are committed to the local cache before being returned. `provider_calls` in the response counts real calls only.

The backend (`backend/src/retrieval/vectors.ts`) validates the AI service contract strictly: exact model (`gemini-embedding-2`), dimension (1536), one vector per requested modality, finite values, correct dimensionality, nonzero norm. Any deviation is a 502 `QUERY_EMBEDDING_CONTRACT`, never silently repaired.

## Vector retrieval (Phase 2)

`VectorClient` queries the `retailvision_products` Qdrant collection:

- Named slots `text`/`image`, cosine distance, exact search (`params.exact=true`), filtered by `snapshot_id`, `embedding_model`, `embedding_dimension`, `has_vector`, and — when filters are active — an explicit `product_id IN (eligible)` allowlist.
- Every hit is identity-checked: canonical `product_id` must map to the deterministic UUIDv5 point address (`pointId`, SHA-1 namespace `6ba7b811-…` over `https://retailvision.local/products/<id>` — the same adapter the loaders use), payload snapshot/model/dimension must match, and duplicate product hits are rejected. Mismatches fail closed with 502 `VECTOR_IDENTITY_MISMATCH`.
- Each query vector fans out to **both** target slots (`text_to_text`, `text_to_image`, `image_to_text`, `image_to_image`), same-modality weight 1.0, cross-modal 0.7. A target slot with zero coverage contributes an empty channel rather than an error.
- Products with pending embeddings simply have no vector and cannot match; nothing is fabricated. `embedding_availability` per candidate reports which modalities actually exist, verified against stored vectors and per-modality cache-key provenance markers.

## Structured retrieval (Phase 3)

`SqlEvidence` (`backend/src/retrieval/sql.ts`) uses a read-only `pg` pool (`default_transaction_read_only=on`, statement timeout) against schema `retailvision`:

- `context()`: snapshot ID, `as_of_date`, product count, image-target count from `dataset_state`.
- `eligible()`: distinct product IDs satisfying store/shelf/stock/promotion filters, joined through `placements → inventory → product_promotions → promotions`. Unknown store/shelf → 404; shelf outside store → 400.
- `hydrate()`: full canonical product rows plus per-placement retail rows (store/shelf names, stock, reorder level, deficit, 7d/30d sales, base/current price, active promotion JSON), and the primary supplier. Every returned ID is a real `OFF_<barcode>` primary key — there is no ID invention path.

## Knowledge graph retrieval (Phase 4)

`GraphEvidence` (`backend/src/retrieval/graph.ts`) uses `neo4j-driver` in a READ transaction:

- Verifies `RVLoad {id:'main'}` snapshot ID equals the PostgreSQL snapshot before reading edges — a mismatch is 503 `DATASET_MISMATCH`, never mixed-source evidence.
- Retrieves `BELONGS_TO`, `LOCATED_ON`, `HAS_PROMOTION`, `HAS_PRODUCT`, `SUPPLIES`, `LOCATED_IN` edges scoped to candidate products and their exact placement IDs.
- `validateRelationships` recomputes the **expected** edge set deterministically from SQL evidence (same `relationship_id = sha256(canonical(...))` scheme as the loader) and requires an exact canonical match for every returned edge. Unrelated, duplicated, or inconsistent edges → 502 `GRAPH_EVIDENCE_MISMATCH`. Missing expected edges are counted, not invented.
- Neo4j unavailability degrades gracefully: `source_status.neo4j="unavailable"`, warning `GRAPH_UNAVAILABLE`, status `partial` — candidates still return SQL/vector evidence with empty `relationships` and `missing_data` including `graph`.

## Evidence fusion (Phase 5)

`rankCandidates` (`backend/src/retrieval/fusion.ts`) performs weighted reciprocal-rank fusion (k=60) across all search channels, deduplicated per channel and per product, sorted by score then `product_id` for determinism, truncated to `top_k`.

Each candidate carries:

- `ranking_score` + `ranking_method: "weighted_reciprocal_rank_fusion_k60"` — an ordinal fusion score, **not** a probability.
- `confidence.kind: "uncalibrated_retrieval_support"` with `supporting_searches`/`possible_searches` counts and `recognition_accuracy: null`. Similarity scores are never presented as recognition accuracy; the response always warns `SIMILARITY_IS_NOT_RECOGNITION_ACCURACY` and `RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA`.
- `vector_evidence`: per-channel rank, cosine similarity, Qdrant point ID — full provenance.
- `product` (canonical fields minus internal `search_text`/`image_sha256`), `embedding_availability`, `retail[]`, `supplier`, `relationships[]`, `missing_data[]` (null stock/sales/price per placement, absent supplier/ingredients/category, pending graph edges), and `sources[]` tracing every record to `qdrant`/`postgresql`/`neo4j` with concrete IDs.
- `coverage`: global vector counts and pending totals; `PARTIAL_EMBEDDING_COVERAGE` is always warned while generation is incomplete.

Response `status`: `ok` (all sources), `partial` (graph unavailable or incomplete graph evidence), `no_matches` (empty eligible scope or zero hits — no fabricated candidates; graph is not queried).

## Live verification (7 December 2026)

Against the real PostgreSQL/Neo4j/Qdrant snapshot (3,000 products; 1,148 text + 838 image vectors; 3,049 jobs pending):

| Check                                           | Result                                                                                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Reference query `OFF_0011110605870` (text)      | `status=ok`, 5 candidates, SQL+Neo4j+Qdrant all available                                                                              |
| Top-1                                           | same product, self-match cosine 1.0, 2 supporting searches                                                                             |
| Candidate evidence                              | retail placements, supplier `SUP_029`, graph relationships present                                                                     |
| Text query `chocolate biscuits`                 | **429 `EMBEDDING_COOLDOWN`**, `retry_not_before=2026-12-08T08:00:00Z` — zero provider calls                                            |
| Pending-embedding reference `OFF_0013495113513` | **409 `EMBEDDING_PENDING`** — no fabricated vector                                                                                     |
| Blank/invalid body                              | **400 `INVALID_QUERY`**                                                                                                                |
| `npm run check`                                 | **passed**: 250 tests (3 frontend, 30 backend incl. 25 retrieval, 17 AI, 200 ingestion + 11 opt-in skipped), both builds, lint, format |

Smoke response saved at `data/reports/m6_smoke_reference.json` (Git-ignored).

Note: an unrelated stale `backend/dist/server.js` process was found holding port 4000 with pre-update credentials; it was stopped before verification. `npm run dev:backend` now serves the current build.

## Automated tests

- `backend/tests/retrieval.test.ts` (25 tests): all input shapes, reference mode without provider calls, pending-reference 409, SQL-mapping failure, empty scope skipping provider work, PostgreSQL/Qdrant fail-closed, graph degradation and snapshot-mismatch rejection, input validation, 429 `Retry-After`, malformed JSON/oversized bodies, upstream embedding-contract enforcement, RRF dedup/determinism, graph edge dedup and foreign-store rejection, UUID adapter parity with the Python loader.
- `ai-service/tests/test_query_embeddings.py` (7 tests): multimodal shapes, cache reuse, corrupt/mislabeled image rejection before provider, catalog-image reuse without mutation, cooldown blocking a combined query atomically, provider-disable switch, FastAPI redacted errors.
- All mocks; no test calls Gemini or mutates real stores.

## Commands

```powershell
npm run dev            # frontend + backend + ai-service
# POST http://127.0.0.1:4000/api/v1/retrieval
#   {"reference":{"product_id":"OFF_0011110605870","modality":"text"},"top_k":5}
npm run check
```

Configuration (root `.env`, database credentials from `.env.database`): `RETRIEVAL_TIMEOUT_MS`, `POSTGRES_URL`, `NEO4J_*`, `QDRANT_*`, `GEMINI_EMBEDDING_MODEL`, `EMBEDDING_DIMENSION`, `QUERY_EMBEDDING_ALLOW_PROVIDER`, `QUERY_EMBEDDING_TIMEOUT_SECONDS`, `QUERY_EMBEDDING_MAX_RETRIES`, `QUERY_EMBEDDING_MAX_RETRY_WAIT_SECONDS` — all documented in `.env.example`.

## Known limitations

- **Embedding coverage is partial** (1,986/5,035). Pending products cannot be retrieved by content queries; reference mode reports `EMBEDDING_PENDING` honestly. Fresh text/image queries depend on remaining Gemini quota after 2026-12-08 08:00 UTC.
- Query embeddings use `task: search result | query:` prompting while catalog vectors use `title: ... | text: ...`; cross-modal alignment is diagnostic-level (Milestone 5B showed 14/20 paired top-1), not validated retrieval accuracy.
- RRF scores are ordinal support signals, not calibrated relevance; there is no held-out relevance benchmark, no LLM answer generation, no YOLO/OCR/shelf recognition, and no frontend retrieval UI yet.
- Graph evidence is verified against SQL-derived expectations; products without retail placements return fewer relationships and explicit `missing_data` entries.
- `no_matches` and `partial` are distinct from errors; clients must not treat empty candidates as proof of absence beyond the filtered scope.
