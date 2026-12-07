# Milestone 5B: Embedding Coverage and Retrieval Validation

## Status

**Validation is implemented and verified; full embedding generation is still incomplete.**

This run occurred on 7 December 2026, before the provider's allowed retry time of **8 December 2026 at 08:00 UTC (13:30 IST)**. No Gemini calls were made. The existing source data, preparation manifest, generation checkpoint, cache contents and Qdrant points were preserved.

## Verified coverage

| Modality | Manifest targets | Cache + Qdrant verified | Pending |
| -------- | ---------------: | ----------------------: | ------: |
| Text     |            3,000 |                   1,148 |   1,852 |
| Image    |            2,035 |                     838 |   1,197 |
| Total    |            5,035 |                   1,986 |   3,049 |

- 5,035 unique manifest cache keys and unique `(point_id, vector_name)` pairs.
- 3,000 product payload points; 838 products have both completed modalities.
- No conflicting vectors, unmarked vectors, remote-only results, cached-only uploads, failed jobs, unreferenced cache entries, or duplicate manifest jobs were found.
- Every completed vector has the configured 1536 dimensions, finite values, unit norm, matching cache checksum/content contract, and the correct per-modality Qdrant cache-key marker.
- All point payloads retain the expected canonical product ID, barcode, model, dimension, source snapshot and metadata.
- PostgreSQL source parity, including 3,000 products, was verified before retrieval checks.

The preparation manifest's `status: pending` values are immutable preparation-time intent. Completion is **not** written back into that source manifest: it is joined from SQLite cache entries and Qdrant vectors/provenance markers. The new `data/reports/embedding_job_coverage.jsonl` records this join for every manifest job.

## Retrieval method

`npm run validate:retrieval` performs database reads only, using existing completed vectors as queries. It never constructs a Gemini client or generates new query vectors.

Default test configuration: **20 deterministic samples per mode**, **top-k 5**, **seed 42** (a fixed derived seed for each mode). Source products are sampled from the completed corpus; cross-modal samples require both modalities for the same product. This is a partial, source-order-biased corpus, not a held-out benchmark.

For each query:

1. Use the verified locally cached vector as query input.
2. Query the appropriate Qdrant named slot with exact search and model/dimension/snapshot filters; exclude the query product for neighbor checks.
3. Independently compute exhaustive cosine scores over the available target corpus.
4. Check result count, score finiteness, score agreement, descending order, and exact top-k membership with floating-point/tie tolerance.
5. Check uniqueness, UUID storage address ↔ canonical ID mapping, provenance, and PostgreSQL product name/barcode.
6. Retain readable results and source product names in the generated report for inspection.

Identical/near-identical vectors can tie, so exact top-k validation allows equivalent scores at the cutoff. Brand/category overlap is descriptive metadata, not a relevance label.

## Actual retrieval results

**120 queries and 600 result-ID mappings passed** exact-score/ranking and PostgreSQL checks.

| Mode                  |                             Corpus | Queries | Same-product Top-1 | Same-product Top-5 | Additional observation                          |
| --------------------- | ---------------------------------: | ------: | -----------------: | -----------------: | ----------------------------------------------- |
| Text self-search      |                 1,148 text vectors |      20 |              20/20 |              20/20 | Storage/identity sanity check                   |
| Image self-search     |                  838 image vectors |      20 |              20/20 |              20/20 | Storage/identity sanity check                   |
| Description neighbors | 1,148 text vectors, excluding self |      20 |                N/A |                N/A | 18/20 had a brand/category overlap within top 5 |
| Visual neighbors      |  838 image vectors, excluding self |      20 |                N/A |                N/A | 20/20 had a brand/category overlap within top 5 |
| Text → image          |                  838 image vectors |      20 |              14/20 |              19/20 | Paired-source same-product diagnostic           |
| Image → text          |                 1,148 text vectors |      20 |              14/20 |              17/20 | Paired-source same-product diagnostic           |

Mean Qdrant query latency by mode was approximately **13–20 ms** in this local run. This excludes source validation, the independent exhaustive reference calculation, and any future query-embedding latency.

Examples observed with self excluded:

- Description of **Celery** (`OFF_0000651511016`) → **Celery Sticks** (`OFF_00045766`), cosine score **0.8867**.
- Image of **Potato chips** (`OFF_00005487`) → **Cracked Black Pepper & Salted Popped Potato Chips** (`OFF_00099165`), score **0.7896**.
- Some neighbors are broader than the product type: for example, the whole-kernel-corn description returned same-brand black beans first. The report retains these results rather than treating metadata overlap as proof of correctness.

These tests establish retrieval operation and identity integrity. Self-search is not semantic accuracy; cross-modal ranks here are not shelf-recognition accuracy. Fresh natural-language questions, unseen images, crop matching, manually judged retrieval relevance, and full-corpus results remain untested.

## Worker review and improvements

- Existing safeguards retained: immutable source verification, content/model/dimension cache keys, independent batched contents, no more than six image inputs per batch, request-size/RPM bounds, `autoTruncate=false`, retry/backoff, and no overwriting conflicting vectors.
- Returned batches are still committed to durable local cache before vector writes. Read-back verification and provenance markers precede completion acknowledgement.
- **Restart-safe cooldown enforcement:** worker `0.7.2` reads the reported deadline before any Gemini call, including the model metadata GET. Future deadlines are rounded upward to the next UTC second. Generation preserves the deadline in a new `provider_cooldown.json` checkpoint so a later progress report cannot erase it. Existing manifest/cache/generation checkpoints are not deleted.
- This 5B validation only reads the existing cooldown report; it does not create/overwrite live cooldown state. The migration/persistence behavior is tested with temporary fixtures. Actual generation persists it when run.
- **Cached upload priority:** recoverable cached vectors in a mixed batch are uploaded before any uncached generation attempt. A quota pause therefore does not prevent recovery of already-paid results.
- Tests prove a fresh process makes zero model/embedding HTTP calls before the deadline and allows a mocked call only once it expires. Invalid persisted timestamps fail closed.

## Commands

Before the retry time, use provider-free operations:

```powershell
npm run validate:retrieval
npm.cmd run embed:products -- --plan
npm.cmd run embed:products -- --validate
npm run test:retrieval
npm run test:embeddings
npm run check
```

Optional retrieval configuration:

```powershell
npm.cmd run validate:retrieval -- --samples 20 --top-k 5 --seed 42
```

After **2026-12-08 08:00 UTC / 13:30 IST**, resume with:

```powershell
npm run embed:products
```

The worker reuses completed embeddings and processes pending jobs. The reported free-tier limit is 1,000 embedding requests/day; the retry time is not a guarantee that all remaining jobs can finish in one run. No automatic future process is scheduled by this milestone.

## Generated evidence

Verification completed successfully:

- **25 retrieval-validation tests passed**, including identity drift, missing vectors, cache corruption, wrong ranking, score ties, leave-one-out filters, PostgreSQL mismatches, deterministic sampling and provider-free execution.
- **25 embedding-worker tests passed**, including the new restart-safe cooldown and cached-upload-priority cases.
- **`npm run check` passed: 210 standard tests**, both application builds, linting and formatting. The 11 opt-in database integration tests were intentionally skipped; this milestone's live SQL/Qdrant validation was read-only.
- **120 live retrieval queries / 600 result-ID checks passed**, with no Gemini calls or database/checkpoint mutations.

- `data/reports/retrieval_validation.json`: coverage, SQL parity, retrieval checks, per-mode metrics, examples, runtime cooldown and unchanged-input assertions.
- `data/reports/embedding_job_coverage.jsonl`: one joined status per manifest job.
- Existing `embedding_generation.json` and cache were left intact. No vector generation, deletion, or database writes occurred.

The validator rechecks source/checkpoint hashes and the entire Qdrant point content after the queries. SQLite empty-WAL/SHM read-lock bookkeeping is not interpreted as changed embedding data. Reports are generated separately and remain Git-ignored.
