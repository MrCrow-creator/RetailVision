# Gemini Embedding 2: Offline Generation

This is the next unfinished stage after the expanded Milestone 5 database integration. It implements the original plan's Gemini embedding integration and populates the existing Qdrant vector slots. It does not add query endpoints, product matching, vision inference, or LLM answers.

## Input contract

- Canonical Product Master and synthetic snapshot remain read-only.
- `data/embeddings/product_embedding_manifest.jsonl` is the immutable workload prepared in Milestone 5: 3,000 text jobs and 2,035 verified JPEG image jobs for this snapshot.
- Before processing, the worker validates source checksums and compares the manifest with the deterministic preparation output. IDs, paths, modality, model, dimension, preprocessing and content hashes cannot drift unnoticed.
- Each job references one canonical `OFF_<barcode>` ID, its deterministic Qdrant address, one input, and one named vector (`text` or `image`). Query-time embeddings are a later retrieval-stage responsibility.

## Provider contract

The worker uses the official Gemini REST API through the project's existing `httpx` dependency:

- `GET /v1beta/models/gemini-embedding-2` checks account/model availability before the first uncached batch.
- `POST /v1beta/models/gemini-embedding-2:batchEmbedContents` sends separate `requests`, each with exactly one content input. This prevents accidental aggregation across products.
- Current REST configuration is `embedContentConfig: {outputDimensionality: 1536, autoTruncate: false}`. The dimension follows configuration; silent truncation is disabled so the provider rejects over-limit input instead of indexing a silently truncated product record.
- Text uses the existing `title: ... | text: ...` format. Images use inline base64 JPEG/PNG bytes after source checksum verification. Embedding 1's `taskType` is not sent.
- The provider response must contain exactly one vector per input in request order. Each must have the configured dimension, only finite numeric values, and a nonzero finite norm. Accepted values are L2-normalized for cosine storage. No placeholder vectors are produced.
- The documented input limit is 8,192 tokens per embedding. This worker relies on the provider's `autoTruncate=false` enforcement, rather than pretending that character counts are exact token counts. Provider-reported usage is recorded when present; it is not a price estimate.

References checked during implementation:

- [Model and modality limits](https://ai.google.dev/gemini-api/docs/embeddings)
- [Batch REST contract and response ordering](https://aistudio.google.com/api-reference/embeddings/batch-embed-contents)
- [Embedding configuration, including autoTruncate](https://aistudio.google.com/api-reference/embeddings/embed-content)

## Batching and retry behavior

- Default maximum: 32 independent jobs per HTTP batch, at most **six image inputs across the entire batch**, and an 8 MiB serialized request budget. Each image embedding still contains only one image.
- The worker is sequential and throttled to 30 requests/minute by default. The setting applies to model checks and retries as well as embedding requests.
- Retry transport errors and HTTP 408/429/500/502/503/504 with bounded exponential backoff. Honor `Retry-After` and Google's `RetryInfo.retryDelay`. A cooldown exceeding the configured wait limit defers the run rather than retrying early.
- Worker version `0.7.1` records the HTTP status, computed retry wait, UTC retry-not-before timestamp, and allowlisted quota identifiers/limits when available. Raw provider messages, project dimensions, request content and credentials are excluded from these diagnostics.
- Worker `0.7.2` also enforces recorded deadlines across restarts, including model metadata GETs. Generation preserves them in `data/embeddings/provider_cooldown.json` before refreshing progress. Cached uploads are recovered before trying any uncached generation. Milestone 5B validation is provider-free; see [`milestone-5b.md`](milestone-5b.md).
- Authentication/configuration/quota failures stop the run with a safe error code. Raw provider bodies, API keys, image bytes, and request contents are never logged.
- HTTP 400, response-count errors, and malformed vectors quarantine the affected batch's uncached jobs. `--retry-failed` retries quarantined work after the cause is resolved. Cached vectors remain reusable even if a later upload failed.
- Oversized requests stop before network submission. Lower batch size if using larger images in a future snapshot. This initial dataset uses small 400px product images.

## Durable cache and resumability

`data/embeddings/embedding_cache.sqlite3` is a local embedding-result/job journal using Python's standard-library SQLite, WAL and full synchronous commits. It is not used as an operational retail datastore.

Each entry is keyed by the manifest cache key, which incorporates product ID, source checksum, modality, model, dimension and preprocessing version. It records the exact contract, vector JSON/checksum, status, safe error code and timestamps.

1. Read and verify existing local/remote state before calling Gemini.
2. Reuse a valid cached vector whenever available.
3. Commit **all returned vectors in one local transaction before any Qdrant upload**.
4. Update only the relevant Qdrant named vector, preserving the other modality and all source payloads.
5. Read vectors back and compare with a float32-aware tolerance.
6. Set a per-modality `embedding_text_cache_key` / `embedding_image_cache_key` payload marker, verify it, then mark the local job uploaded.

If upload fails, restarting uses the cached vector with no repeated embedding request. If the local cache is lost but Qdrant still contains a valid vector with the matching provenance marker, the cache is recovered from Qdrant without a Gemini call. A crash after vector upload but before marker persistence is recoverable using the durable cache.

Unattributed, conflicting, or checksum-corrupted vectors are not silently overwritten or regenerated. The worker shares the existing data-directory writer lock with source pipelines to avoid competing local jobs. Source file checksums are rechecked at completion.

There is an unavoidable external-request boundary: a transport failure or process termination after Google accepts a request but before the response is durably committed can lead to a repeated request. The API does not provide an exactly-once guarantee. Successfully cached or provenance-verified remote embeddings are never regenerated by this worker.

## Commands

```powershell
# Read-only local plan: no provider/Qdrant requests and no file writes.
npm.cmd run embed:products -- --plan

# Small live probe: the first two manifest jobs are a text/image pair.
npm.cmd run embed:products -- --limit 2

# Generate/resume all jobs, using cached/remote completions first.
npm run embed:products

# Optional modality selection.
npm.cmd run embed:products -- --modality text
npm.cmd run embed:products -- --modality image

# Restore/upload cached vectors without calling Gemini.
npm.cmd run embed:products -- --cache-only

# Retry quarantined input/response failures after resolving the cause.
npm.cmd run embed:products -- --retry-failed

# Validate cache/provenance/vector state without provider calls or vector writes.
npm.cmd run embed:products -- --validate

# Inspect the last generation report.
npm.cmd run embed:products -- --inspect-report

# Tests.
npm run test:embeddings
npm run check
```

`--limit` counts **manifest jobs**, not products. Bounded runs report their selected scope and cannot claim full-manifest completion. Exit codes: 0 selected scope complete (or plan/report inspection), 2 incomplete/blocked scope, 1 setup failure, 130 interrupted.

## Configuration

The worker extends the existing database configuration and environment precedence. Secrets stay in `GEMINI_API_KEY`; no real key belongs in `.env.example`.

| Variable                           | Default                                      |
| ---------------------------------- | -------------------------------------------- |
| `GEMINI_EMBEDDING_MODEL`           | `gemini-embedding-2`                         |
| `EMBEDDING_DIMENSION`              | `1536`                                       |
| `EMBEDDING_BATCH_SIZE`             | `32` (maximum 100 jobs; image cap remains 6) |
| `EMBEDDING_REQUESTS_PER_MINUTE`    | `30`                                         |
| `EMBEDDING_MAX_RETRIES`            | `3`                                          |
| `EMBEDDING_TIMEOUT_SECONDS`        | `60`                                         |
| `EMBEDDING_MAX_RETRY_WAIT_SECONDS` | `120`                                        |
| `EMBEDDING_MAX_REQUEST_BYTES`      | `8388608`                                    |

Account limits may be lower than configured throttles; adjust to the actual Gemini quota. The worker does not change account billing or quota settings.

## Reports and validation

- `data/reports/embedding_generation.json`: selected scope, progress, real request/retry counters, usage metadata, completion/error state, source fingerprint and manifest checksum. Updated after each batch.
- `data/reports/embedding_validation.json`: validation of current source/cache/Qdrant state. No Gemini calls or vector mutations; only the report and the ordinary run-lock bookkeeping are written.
- Original source CSVs, database loads and the preparation manifest remain unchanged. Cache and reports are Git-ignored through the existing `data/embeddings/` and `data/reports/` rules.
- Unit tests use mocked provider responses/isolated in-memory Qdrant behavior. Artificial test vectors are never uploaded to the real product collection. Live verification uses actual Gemini responses only.

## Initial verified checkpoint (2026-12-04)

The worker implementation and project checks passed. The first full generation attempt stopped on the provider's `gemini_retry_after_deferred` condition: its requested cooldown exceeded the configured 120-second wait limit. **Full-manifest generation is not complete.**

| Measure                                             |                             Verified result |
| --------------------------------------------------- | ------------------------------------------: |
| Text vectors in Qdrant                              |                                 536 / 3,000 |
| Image vectors in Qdrant                             |                                 462 / 2,035 |
| Durable, read-back-verified vectors                 |                                         998 |
| Remaining jobs                                      |                                       4,037 |
| Invalid/conflicting vectors found during validation |                                           0 |
| Full-run embedding HTTP attempts                    |                      88 (including retries) |
| Retries performed                                   |                                          10 |
| Provider-reported input tokens in that run          |                                     198,217 |
| New worker tests                                    |                                   21 passed |
| Normal project checks                               | 181 tests passed, builds/lint/format passed |

The full run reused two vectors from an earlier bounded live probe and generated 996 additional vectors. Repeating the bounded probe used zero Gemini calls. Full-manifest validation subsequently verified all 998 existing results with zero provider calls and honestly returned incomplete coverage for the remaining 4,037 jobs. Database parity validation still passed, and the canonical source and original preparation manifest checksums were unchanged.

After the provider permits requests again, `npm run embed:products` resumes pending jobs. Do not regenerate or delete completed cache entries. The runtime JSON reports are authoritative if later runs advance beyond this checkpoint.

## Latest resumed checkpoint (2026-12-07)

The resumed run reused all 998 previous embeddings without regeneration and added **988 new embeddings**. It stopped after an HTTP 429 identifying the quota `EmbedContentRequestsPerDayPerProjectPerModel-FreeTier`, with a reported limit of **1,000 requests/day**.

The provider specified `retry_not_before=2026-12-08T07:59:59.640121+00:00`. Resume **no earlier than 8 December 2026 at 08:00 UTC / 13:30 IST**. This is the earliest provider-permitted retry time, not a guarantee that quota will then be available. No further Gemini calls were made after the pause.

| Measure                                    |                                         Verified result |
| ------------------------------------------ | ------------------------------------------------------: |
| Text vectors in Qdrant                     |                                           1,148 / 3,000 |
| Image vectors in Qdrant                    |                                             838 / 2,035 |
| Total durable, verified embeddings         |                                                   1,986 |
| New embeddings in this resumed run         |                                                     988 |
| Prior embeddings reused                    |                                                     998 |
| Remaining jobs                             |                                                   3,049 |
| Invalid/conflicting embeddings found       |                                                       0 |
| Embedding HTTP attempts in this run        |                                  85 (including retries) |
| Retries performed                          |                                                      19 |
| Provider-reported input tokens in this run |                                                 173,252 |
| Embedding tests                            |                                               22 passed |
| `npm run check`                            | Passed: 182 standard tests, builds, lint and formatting |

Full-manifest validation verified all 1,986 existing vectors and correctly reported 3,049 pending jobs, using **zero provider calls**. PostgreSQL/Neo4j/Qdrant parity validation passed and all source checksums remain unchanged. The 11 opt-in database tests were skipped by the standard check; database state was additionally verified with `npm run db:validate`.

**Full embedding generation remains incomplete because of the provider quota.** The runtime reports supersede these documented checkpoints when later runs make progress.
