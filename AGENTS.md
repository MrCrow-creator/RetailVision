# RetailVision Agent Context

Read this file first in a new session. Use `PROJECT_SPEC.md` for the full architecture and `README.md` for setup commands.

## Project Identity

RetailVision is a final-year BE AI and Data Science implementation/adaptation inspired by mKG-RAG. It is a retail multimodal knowledge intelligence platform, not a paper reproduction, generic chatbot, simple RAG demo, or CRUD dashboard.

## Locked Architecture

- Frontend: React + TypeScript + Vite + Tailwind CSS.
- Orchestration API: Node.js + Express + TypeScript.
- AI boundary: Python + FastAPI; later owns YOLO, PaddleOCR, and embedding workflows.
- Exact operational data: PostgreSQL.
- Relationships and graph traversal: Neo4j.
- Semantic and multimodal vectors: Qdrant.
- Primary embeddings: Google Gemini Embedding 2, configurable dimension (initially 1536).
- Grounded answer generation: OpenAI, using fused evidence only.
- Stable product key everywhere: `OFF_<barcode>`. Never invent independent product IDs.

## Current State

- Milestones 1–5 are implemented, including expanded PostgreSQL/Neo4j/Qdrant database loading.
- Frontend checks the Express health endpoint.
- Express checks its own health and can check FastAPI health.
- `npm run ingest:off` creates a bounded OFF raw snapshot, canonical CSV, images, and quality report.
- Offline Gemini Embedding 2 worker is implemented; live coverage is recorded in `data/reports/embedding_generation.json`. Query retrieval, vision, OCR, and LLM reasoning are not implemented.
- `npm run normalize:products` produces a separate canonical CSV, image metadata, search text, and review flags.
- `npm run generate:retail` generates seeded, validated retail CSVs linked to canonical products.
- `npm run db:load` loads the verified snapshot into PostgreSQL, Neo4j and Qdrant; `db:validate` checks parity.
- `npm run embed:products` consumes the verified manifest, caches real vectors and fills Qdrant named slots resumably. `--plan` is local-only; `--validate` checks cache and vectors without Gemini calls.
- Last verified embedding checkpoint (2026-12-07): 1,148 text + 838 image vectors; 3,049 jobs pending. Gemini reported a 1,000-request/day free-tier quota and retry-not-before 2026-12-08 08:00 UTC (13:30 IST). Respect that time before another generation attempt. Runtime reports are authoritative; full-manifest generation is not complete.
- Milestone 5B adds `npm run validate:retrieval`: read-only cache/Qdrant coverage plus existing-vector text/image/cross-modal retrieval checks against PostgreSQL. This does not implement fresh-query embeddings or a public retrieval API. See `docs/milestone-5b.md` and the runtime retrieval report.
- Milestone 6 adds `POST /api/v1/retrieval` (text/image/combined/catalog-reference) fusing Qdrant named-slot search, PostgreSQL evidence and verified Neo4j relationships, plus AI-service `POST /embeddings/query` with durable query cache and cooldown enforcement. See `docs/milestone-6.md`. Fresh query embeddings remain quota-gated until 2026-12-08 08:00 UTC.
- Milestones 7.2–7.5 add the grounded answer pipeline: `backend/src/answer/` (evidence context builder, vendor-neutral `LlmProvider`, `GroqProvider` via native fetch, `AnswerService` + structural grounding validator) exposed as `POST /api/v1/answer`. Groq config is `GROQ_API_KEY`/`GROQ_MODEL`/`GROQ_BASE_URL`/`GROQ_TIMEOUT_MS` (default model `openai/gpt-oss-120b`; `llama-3.3-70b-versatile` was decommissioned by Groq). Answer statuses are `answered|partial|insufficient_evidence|grounding_failed`; grounding verifies source IDs structurally only (`semantic_entailment_verified: false`).
- Milestone 7.6 adds the frontend `AnswerPanel` (`frontend/src/components/AnswerPanel.tsx`) posting to `/api/v1/answer` via `answerQuery()` in `frontend/src/services/api.ts`.
- Further milestone work requires explicit user confirmation.

## Repository Map

- `frontend/`: browser application.
- `backend/`: API and future evidence orchestration.
- `ai-service/`: Python model/inference boundary.
- `pipelines/ingestion/openfoodfacts/`: offline CLI, schema, normalization, and resumable downloads.
- `pipelines/ingestion/canonicalization/`: local Milestone 3 transformation and validation.
- `pipelines/ingestion/retail/`: Milestone 4 synthetic generation, schemas and relational validation.
- `pipelines/ingestion/databases/`: Milestone 5 loaders, SQL/Cypher migrations, embedding manifest preparation.
- `pipelines/ingestion/embeddings/`: Gemini REST client, durable local job cache, resumable worker and vector read-back validation.
- `pipelines/ingestion/retrieval_validation/`: provider-free coverage and retrieval diagnostics using completed vectors.
- `backend/src/retrieval/`: Milestone 6 retrieval service — schemas, vector client, SQL/Neo4j evidence, fusion, routes.
- `ai-service/app/embeddings/`: query-embedding schema, cache and cooldown-aware service behind `/embeddings/query`.
- `docker/compose.databases.yaml`: local persistent databases; credentials in ignored `.env.database`.
- `docs/milestone-5.md`: database contracts, source-verified model configuration and measured counts.
- `docs/milestone-6.md`: retrieval API contract, live verification and limitations.
- `data/synthetic/`: generated retail CSVs and deterministic metadata (Git-ignored).
- `data/processed/product_master.csv`: canonical product dataset (generated, Git-ignored).
- `data/processed/product_master_canonical.csv`: separately validated Milestone 3 candidate dataset.
- `data/reports/openfoodfacts_quality.json`: measured quality and provenance (generated).
- `docs/openapi.yaml`: current backend API contract.
- `PROJECT_SPEC.md`: architecture, boundaries, data rules, and milestone plan.

## Engineering Rules

- Keep secrets in environment variables; never commit `.env`.
- Preserve PostgreSQL, Neo4j, Qdrant, Gemini Embedding 2, OpenAI, YOLO, and PaddleOCR choices unless the user approves a change.
- Deterministic code computes stock conditions and analytics; the LLM explains retrieved evidence and must not invent facts.
- Add only milestone-relevant folders and dependencies.
- Run `npm run check` before declaring a milestone complete.
- OFF codes follow official leading-zero normalization. Image-folder padding is separate from product identity. GS1 checksum is a reported diagnostic, not the ID rule.
- Raw snapshots are immutable. Bump `PIPELINE_VERSION` when changing normalization/schema so cached products cannot silently survive changed rules. Later pipelines consume Product Master references, not every cached image in the raw directory.
- Milestone 3 preserves input IDs verbatim and never overwrites Milestone 2 data. Version canonical rules with `CANONICAL_VERSION`. Later consumers must honor `image_valid` and `nutrition_review_required`; the completeness score is not an accuracy guarantee, and sorted category tags do not imply a leaf hierarchy.
- Retail data is explicitly synthetic; never write operational values back into Product Master. Promotions are placement/store-scoped, and inventory must match the exact placement tuple. Reproduce using seed + fixed simulation date + input checksum; version rule changes with `RETAIL_VERSION`. Metadata timestamps are labeled simulation time; wall-clock execution times are logged only.
- Database loads are snapshot-bound: never truncate/recreate existing stores on source/config mismatch. SQL is the exact-value source; graph parity is checked against SQL. Qdrant UUIDs are storage addresses only, with canonical product_id in every payload. Never fill missing vectors with placeholders or erase existing vectors during metadata reloads.
- Embeddings are cached before upload. Never overwrite conflicting/unknown vectors or silently truncate provider input. Resume through cache keys and per-modality provenance markers; a bounded run must not be reported as full-manifest completion. The preparation manifest remains immutable; completion state lives in the SQLite cache and reports.
- Persisted Gemini cooldowns gate every provider call, including model metadata checks and fresh query embeddings. Catalog `reference` retrieval reuses stored vectors with zero provider calls. Retrieval diagnostics and RRF scores must not be reported as fresh-query, held-out relevance, or shelf-recognition accuracy; self-search and cross-modal paired-source checks have different meanings.
