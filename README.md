# RetailVision — Retail Multimodal Knowledge Graph Intelligence Platform

RetailVision is a multimodal AI-powered retail intelligence platform that explores the integration of computer vision, semantic retrieval, knowledge graphs, and Retrieval-Augmented Generation (RAG) to enable intelligent product discovery and contextual retail information retrieval.

Inspired by the mKG-RAG research approach, RetailVision adapts and implements a practical, modular architecture that combines visual and textual product retrieval with structured retail records and graph-based relationships. The platform is designed to identify products from visual or textual inputs, retrieve relevant product and operational information, establish contextual relationships, and provide evidence-grounded responses through an LLM.

RetailVision is an independent, college-scale engineering implementation that explores how multimodal retrieval, knowledge representation, and grounded generative AI can be combined into a unified retail intelligence system.

## Current Scope

Milestone 1 establishes the application foundation:

- React, TypeScript, Vite, and Tailwind CSS frontend
- Express and TypeScript orchestration API
- FastAPI AI-service boundary
- Health checks and frontend-to-backend connectivity
- Shared environment contract
- Linting, formatting, tests, and API documentation

Milestone 2 adds an offline **Open Food Facts → immutable raw snapshot → normalization → Product Master** pipeline, with resumable image downloads and a data-quality report.

Milestone 3 adds local, conservative canonicalization of that Product Master, image metadata, deterministic search text, and a separate versioned canonical CSV.

Milestone 4 adds **controlled synthetic retail operational data linked to real Open Food Facts product records**, with seeded generation, relational validation, and reproducible file checksums.

Milestone 5 loads these prepared datasets into PostgreSQL, Neo4j and Qdrant, with migrations, snapshot guards, cross-store validation and an offline embedding-work manifest.

The offline Gemini Embedding 2 worker fills the vector slots resumably (coverage in `data/reports/embedding_generation.json`), and Milestone 6 exposes a unified multimodal retrieval API that fuses Qdrant vectors, PostgreSQL evidence and Neo4j relationships. YOLO, OCR, LLM answers, and the full dashboard remain later work.

## Architecture

```text
React frontend
      |
      v
Node.js / Express orchestration API
      |
      v
Python / FastAPI AI service

Future evidence plane:
Gemini Embedding 2 -> Qdrant
Neo4j relationships + PostgreSQL exact data
                |
                v
         Evidence fusion -> OpenAI
```

See [`PROJECT_SPEC.md`](PROJECT_SPEC.md) for responsibilities, data rules, retrieval flows, and milestones.

## Prerequisites

- Node.js LTS `22.13+` or `24+` (the current workspace uses Node.js `22`)
- npm `10+`
- Python `3.11+`

Milestone 5 local database setup requires Docker Desktop with the Linux engine running. The application health services can still run natively.

## Setup (PowerShell)

```powershell
# On a fresh checkout only; keep an existing .env and add desired OFF_* settings to it.
Copy-Item .env.example .env
npm install
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -e ".\ai-service[dev]"
python -m pip install -e ".\pipelines[dev]"
```

Keep real API keys only in `.env`. No key is required for Milestones 1–4.

The current root Python scripts explicitly use the Windows `.venv\Scripts\python.exe` interpreter. For ingestion on Linux/macOS, activate the virtual environment, install `./pipelines[dev]`, and run `python -m ingestion.openfoodfacts` directly.

## Run

Start all three development services from the repository root:

```powershell
npm run dev
```

Available URLs:

| Service                      | URL                                      |
| ---------------------------- | ---------------------------------------- |
| Frontend                     | `http://localhost:5173`                  |
| Backend health               | `http://localhost:4000/api/v1/health`    |
| Backend AI dependency health | `http://localhost:4000/api/v1/health/ai` |
| AI-service health            | `http://localhost:8000/health`           |
| AI-service OpenAPI UI        | `http://localhost:8000/docs`             |

The frontend uses Vite's development proxy, so browser API requests remain same-origin during local development.

Run one service at a time when needed:

```powershell
npm run dev:frontend
npm run dev:backend
npm run dev:ai
```

## Quality Checks

```powershell
npm test
npm run lint
npm run build
npm run format:check
npm run check
```

`npm run check` runs frontend/backend tests and builds, FastAPI tests, ingestion tests, linting, and formatting checks. Automated tests use local fixtures and mocked HTTP, with no dataset or image downloads.

## Milestone 2: Open Food Facts Ingestion

**Milestone 2 is complete only after the pipeline has successfully generated the Product Master and tests pass.** A successful run writes real records only; a shortfall produces the actual count and exit code `2`.

### Source and sample

- Source: [Open Food Facts official exports](https://world.openfoodfacts.org/data).
- Default: `https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz`.
- Only the prefix needed for the configured raw sample is fetched, using resumable 1 MiB HTTP ranges. The default budget is 12,000 raw rows and at most 128 MiB compressed transfer, not the entire database.
- Source URL, final redirected URL, retrieval time in UTC, export ETag/Last-Modified, raw row count, and SHA-256 are recorded in snapshot metadata and the quality report.
- The sample follows export order; selection is deterministic and favors complete records. It is not a random or representative survey of retail products.
- Current nested OFF image/nutrition schemas and legacy exports are supported. See [`PROJECT_SPEC.md`](PROJECT_SPEC.md#15-milestone-2-product-master-contract) for normalization rules and the canonical schema.
- Attribution: **Open Food Facts contributors**. Database: ODbL; individual contents: DbCL; product images: CC BY-SA 3.0. Preserve provenance and attribution when sharing the dataset. See the [OFF data reuse terms](https://world.openfoodfacts.org/terms-of-use).

### Run and resume

From the repository root, after installing the Python pipeline package:

```powershell
npm run ingest:off
```

Rerun the same command to resume. Completed raw samples and normalized records are reused; downloaded images are checked against their saved SHA-256 and skipped. Progress for each image is saved immediately. An interrupted raw import replays cached compressed chunks locally and fetches only missing chunks. If the remote export changes during an unfinished import, the pipeline refuses to combine versions; choose a new snapshot.

Use `npm.cmd` for commands with forwarded options in Windows PowerShell 5.1 (the `npm.ps1` wrapper in this environment can drop them):

```powershell
# Validate cached raw data locally; no network or file writes.
npm.cmd run ingest:off -- --dry-run

# Metadata-only ingestion; URLs are retained but images marked not_checked.
npm.cmd run ingest:off -- --no-download-images

# Retry persisted image failures; successful downloads are still skipped.
npm.cmd run ingest:off -- --retry-failed

# Start a separate immutable raw snapshot with a larger bounded sample.
npm.cmd run ingest:off -- --snapshot expanded --max-raw-records 16000
```

An image URL alone does **not** prove availability. Download-enabled runs verify file size, content type, image format, dimensions, and decoded pixels. The default downloads the actual selected front image's uploaded 400px version from the official AWS mirror, up to four concurrent requests and four requests/second. Legacy direct OFF image URLs are downloaded serially at one request/second. Failed/missing images remain explicitly reported; no substitute identity or invented image is supplied.

HTTP timeouts, transient errors and 429 responses use bounded retries and backoff with `Retry-After` support. A server cooldown above 120 seconds defers that request to a later run. Persisted failures require `--retry-failed`. AWS is periodically synchronized, so recent images can be absent.

### Local source

Supports JSONL (one JSON object per line), CSV, and TSV, optionally gzip-compressed. Official OFF “CSV” exports are **tab-delimited**, so specify `tsv`. Do not convert barcode columns to spreadsheet numbers.

```powershell
npm.cmd run ingest:off -- --source-file "D:\datasets\off-sample.tsv" --source-format tsv --source-url "https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz" --snapshot local-sample
```

Supply `--source-retrieved-at "YYYY-MM-DDTHH:MM:SSZ"` only if the actual retrieval time is known. Otherwise the report marks it unknown and records the import time separately. The local source is never edited; its SHA-256 identifies the input. A changed source or sampling configuration requires a new snapshot name. `--dry-run` also works with a supplied local source before the first import.

### Configuration

Defaults are defined once in `pipelines/ingestion/openfoodfacts/config.py`. Root `.env` uses the `OFF_` prefix; CLI options override environment settings. All non-secret settings used for a run are recorded in the report.

| Variable                        | Default                  | Purpose                                                |
| ------------------------------- | ------------------------ | ------------------------------------------------------ |
| `OFF_TARGET_PRODUCTS`           | `3000`                   | Maximum final Product Master size                      |
| `OFF_MAX_RAW_RECORDS`           | `12000`                  | Bounded raw sample (must be ≥ target)                  |
| `OFF_SOURCE_URL`                | Official JSONL export    | Source/provenance URL                                  |
| `OFF_SOURCE_FORMAT`             | `jsonl`                  | `jsonl`, `tsv`, or `csv`                               |
| `OFF_SOURCE_FILE`               | Empty                    | Optional local source path                             |
| `OFF_SOURCE_RETRIEVED_AT`       | Empty                    | Known retrieval timestamp of supplied source           |
| `OFF_SNAPSHOT`                  | `initial`                | Immutable raw snapshot name                            |
| `OFF_DATA_DIR`                  | Repository `data/`       | Output/cache root                                      |
| `OFF_MAX_SOURCE_BYTES`          | `134217728`              | Compressed export byte budget                          |
| `OFF_DOWNLOAD_IMAGES`           | `true`                   | Download and verify images                             |
| `OFF_IMAGE_TIMEOUT`             | `20`                     | HTTP timeout in seconds                                |
| `OFF_MAX_RETRIES`               | `2`                      | Retries after the first request                        |
| `OFF_IMAGE_WORKERS`             | `4`                      | Maximum concurrent AWS downloads                       |
| `OFF_IMAGE_REQUESTS_PER_SECOND` | `4`                      | Global AWS request-start rate                          |
| `OFF_MAX_IMAGE_BYTES`           | `5242880`                | Maximum bytes per image                                |
| `OFF_USER_AGENT`                | `RetailVision/0.2 (...)` | Project identification; add project contact if desired |

Exit codes: `0` success, `1` configuration/source/I/O failure, `2` insufficient valid products, `130` interrupted. Only one writer per data directory is allowed.

### Outputs and inspection

```text
data/
|-- raw/openfoodfacts/
|   |-- initial/
|   |   |-- metadata.json          Source identity, retrieval dates, sample hash
|   |   |-- export_identity.json   ETag and remote export identity
|   |   |-- chunks/                Checksummed compressed source chunks
|   |   `-- sample.jsonl           Immutable raw records
|   `-- images/                    One image + state/checksum per product
|-- processed/
|   |-- openfoodfacts/             Versioned normalized-record cache
|   `-- product_master.csv         Canonical dataset
`-- reports/
    `-- openfoodfacts_quality.json Counts, missing fields, image outcomes, provenance
```

Generated datasets, images, caches, and reports are Git-ignored. The CSV is UTF-8; `nutrition` and tag lists are JSON-encoded cells. `barcode` and `product_id` must be imported as **text**, including leading zeros. `image_path` is relative to `OFF_DATA_DIR`.

```powershell
# Preview the first three canonical products.
npm.cmd run ingest:off -- --inspect master --rows 3

# Print the complete quality report.
npm.cmd run ingest:off -- --inspect report

# Validate all IDs/schema, uniqueness, report checksum, and local image checksums.
npm.cmd run ingest:off -- --inspect validate

# Run focused ingestion tests, then the complete project checks.
npm run test:ingestion
npm run check
```

The final quality score is the average of seven equally weighted flags: valid barcode, name, brand, category, **verified downloaded image**, ingredients, and nutrition. Metadata-only/dry runs get no image-quality credit. Candidate ranking uses a safe image URL as a provisional image signal before downloads. Missing optional fields never cause record rejection. See the specification for duplicate tie-breaking and nutrition units.

### Verified initial dataset

The `initial` snapshot was retrieved on **2026-09-16 (UTC)** from the official JSONL export. Only **43 MiB** of compressed export chunks were needed. Normalization version `0.2.2` produced:

| Measure                                            | Result                    |
| -------------------------------------------------- | ------------------------- |
| Raw records                                        | 12,000                    |
| Valid unique records                               | 11,922                    |
| Rejected records                                   | 78 (missing product name) |
| Duplicate records removed                          | 0                         |
| Final Product Master                               | 3,000                     |
| Products with image URLs                           | 2,038                     |
| Verified downloaded images                         | 2,035                     |
| Failed downloads                                   | 3 (HTTP 404)              |
| Products without image URLs                        | 962                       |
| Average completeness score                         | 0.9537                    |
| Missing brand / category / ingredients / nutrition | 2 / 1 / 4 / 0             |
| Missing country / packaging                        | 1 / 2,633                 |

Two structurally valid OFF identifiers fail the optional GS1 checksum diagnostic and are flagged in the CSV/report. These numbers describe this local snapshot; a new export/snapshot can differ. The daily-change export was also sampled during compatibility testing, but the final Product Master uses the `initial` full-export sample.

## Milestone 3: Canonical Product Master

This stage processes **only the existing Product Master and its referenced local images**. It runs within the existing Python pipeline package, with no new dependencies or network requests. `npm run ingest:off` retains its Milestone 2 behavior.

### Input and outputs

- Input: `data/processed/product_master.csv` (preserved).
- Source provenance: `data/reports/openfoodfacts_quality.json` (preserved and checksum-checked).
- Initial audit: `data/reports/product_master_audit.json`.
- Separate canonical output: `data/processed/product_master_canonical.csv`.
- Canonical quality report: `data/reports/product_master_canonical_quality.json`.

The canonical CSV is an independently validated candidate for downstream use. It does **not** replace or delete the Milestone 2 CSV. Every input row, `product_id`, and `barcode` is preserved exactly. Duplicate/mismatched IDs or malformed required data stop publication rather than silently dropping rows.

### Commands (PowerShell)

```powershell
# Optional: regenerate the audit without producing a canonical CSV.
npm.cmd run normalize:products -- --audit

# Generate canonical CSV and quality report.
npm run normalize:products

# Read-only: recompute from source and local images, then compare CSV and report.
npm.cmd run normalize:products -- --validate

# Inspect the full report, including per-product review issues.
npm.cmd run normalize:products -- --inspect-report

# Focused tests, then all Milestone 1–3 checks.
npm run test:normalization
npm run check
```

Options: `--input PATH`, `--output PATH`, `--report PATH`, `--source-report PATH`, and `--data-dir PATH`. With custom input, provide its matching provenance report; if no report exists, the retrieval date is explicitly unknown. Defaults use `OFF_DATA_DIR` (repository `data/`). Output/report paths are prevented from overwriting the source CSV, source report, or raw data. On Linux/macOS, use `python -m ingestion.canonicalization` in the installed virtual environment.

### Conservative rules

- **Display text:** NFC Unicode normalization, whitespace cleanup, decoding of semicolon-terminated HTML entities, removal of known formatting tags and invisible formatting artifacts. Preserve display casing, flavor, size, pack counts, ingredient order/percentages, accents, and meaningful joiner characters.
- **Original information:** `source_values` is a JSON object containing the exact original CSV cell for every changed source field. Unchanged source fields remain in the canonical row; the full original CSV also remains available.
- **Brands:** `brand_normalized` is a sorted JSON array of case-folded brand tokens. No accent folding, fuzzy matches, spelling mergers, or hidden brand aliases. `Nestle` and `Nestlé` remain distinct.
- **Categories:** preserve the cleaned display list; derive `category_normalized` from the existing OFF category tags. Retain all genuine hierarchy/multilingual tags. OFF arrays are not ordered paths, so the last tag is never treated as a leaf. Untagged fallback text is explicitly prefixed `text:`.
- **Countries:** preserve the complete display list and derive a sorted `country_normalized` array from OFF country tags. Multiple countries are retained.
- **Missing values:** empty scalar cells and empty JSON objects/arrays, with `missing_value_reasons`. Match only complete placeholder values/tokens (`undefined`, `en:null`, etc.). Distinguish not provided, explicit source-unavailable, explicit source-not-applicable, and ambiguous placeholders. No missing content is fabricated.
- **Quantities:** preserve source declarations; `quantity_normalized` standardizes only simple spacing/unit casing and liter/litre spelling. No conversions or guessed totals for multipacks, mixed units, or unitless counts.
- **Nutrition:** retain the compact JSON object, units/basis, and source values. Flag unusually high weight-nutrient values in `normalization_issues` and `nutrition_review_required`; do not guess corrected values. A mass value above 100 per 100g is flagged; values with a 100ml/ambiguous legacy basis receive a basis-review flag. Downstream factual retrieval must respect these flags.
- **Images:** check every supplied path against local files, enforce containment within the data directory, verify formats/dimensions and decoded pixels using the Milestone 2 validator, and record format, dimensions, byte size, and SHA-256. Invalid/missing paths are cleared from usable `image_path` and retained in `source_values`. No images are redownloaded. `image_available` records observed file presence; only `image_valid` qualifies an image for future embedding work.
- **Search:** deterministic labeled text in a fixed order: product, brand, category keys, ingredients, country keys, packaging, quantity. Excludes nutrition (which can require review), stock, price, promotions, and other nonexistent operational facts.

The original seven-flag **completeness score** is reused through `Product.score()`. Removing placeholder categories can lower it; this is an honest correction of missingness, not loss of valid facts. Nutrition review flags do not convert this score into an accuracy estimate.

### Audited local result

| Measure                                             | Milestone 3 result               |
| --------------------------------------------------- | -------------------------------- |
| Input / output products                             | 3,000 / 3,000                    |
| Duplicate IDs / barcodes                            | 0 / 0                            |
| Canonical columns                                   | 43 (25 existing + 18 added)      |
| Valid images / missing local images / invalid files | 2,035 / 965 / 0                  |
| Image formats                                       | JPEG: 2,035                      |
| Width / height range                                | 60–400 px / 90–400 px            |
| Products with search text                           | 3,000                            |
| Completeness before / after                         | 0.9537 / 0.8679                  |
| Placeholder-only categories discovered              | 1,802                            |
| Nutrition review                                    | 435 products, 632 flagged values |

The report contains exact columns, checksums, source retrieval date, processing timestamp/version, before/after missingness, image statistics, changed-field counts, and per-product issues. Repeated runs with identical CSV bytes, referenced image bytes, and normalization rules produce byte-identical canonical CSVs. Report processing timestamps may differ; validation compares every other report field and all output bytes. See the [canonical schema contract](PROJECT_SPEC.md#16-milestone-3-canonical-dataset-contract).

## Milestone 4: Synthetic Retail Operational Data

Public product datasets describe products, but do not supply complete store-specific stock, supplier, sales, and promotion records. This milestone creates **controlled synthetic retail operational data linked to real Open Food Facts product records** for the academic prototype.

**Real source data:** product IDs, barcodes, names, brands, categories, ingredients, nutrition, countries, and images. **Synthetic context:** fictional stores and suppliers, shelf organization, placements, stock, prices, sales, and promotions. No synthetic values are added to the canonical Product Master. Stock and sales do not represent actual retailer operations or ML predictions.

### Run, validate, inspect

The existing installed `pipelines` package contains this module; no additional dependencies or servers are needed.

```powershell
# Generate all retail CSVs, metadata, and quality report.
npm run generate:retail

# Validate existing files without rewriting anything.
npm.cmd run generate:retail -- --validate

# Load/validate Product Master and preview settings; write no files.
npm.cmd run generate:retail -- --dry-run

# Inspect the full quality report, distributions, and scenario examples.
npm.cmd run generate:retail -- --inspect-report

# Focused tests and all project checks.
npm run test:retail
npm run check
```

CLI options include `--seed`, `--as-of-date`, `--store-count`, `--shelves-per-store`, `--supplier-count`, `--promotion-count`, `--placement-count`, `--input`, `--input-report`, `--output-dir`, `--report`, and `--data-dir`. Windows PowerShell should use `npm.cmd` for forwarded options. On Linux/macOS, use `python -m ingestion.retail` in the installed virtual environment.

Default input: `data/processed/product_master_canonical.csv`, validated with its matching canonical report. Custom inputs must have the same canonical schema; provide `--input-report` to bind a supplied provenance report. Every product reference uses the source `product_id` verbatim. Duplicate/invalid IDs and infeasible placement counts fail rather than producing replacement products.

### Generated datasets

```text
data/synthetic/
|-- stores.csv
|-- shelves.csv
|-- placements.csv
|-- inventory.csv
|-- sales.csv
|-- prices.csv
|-- suppliers.csv
|-- product_suppliers.csv
|-- promotions.csv
|-- product_promotions.csv
`-- metadata.json

data/reports/synthetic_retail_quality.json
```

Each product has one primary supplier and appears in one to four stores by default. A product has **at most one shelf placement per store**, making inventory, prices, and sales straightforward to join. `inventory` and `product_promotions` carry a precise `placement_id` plus the product/store/shelf tuple; validation requires these to agree. Promotion assignments are store/placement-specific, not global product discounts.

Schemas are documented in [PROJECT_SPEC.md](PROJECT_SPEC.md#17-milestone-4-synthetic-retail-contract) and included in `metadata.json`. CSVs use UTF-8, integer counts, ISO dates, and decimal INR amounts with two digits after the decimal point and no currency symbols. All generated files are Git-ignored.

### Configuration and reproducibility

`RetailSettings` reads root `.env` with the `SYNTHETIC_` prefix; explicit CLI values take precedence.

| Variable                           | Default      | Meaning                                         |
| ---------------------------------- | ------------ | ----------------------------------------------- |
| `SYNTHETIC_SEED`                   | `42`         | Fixed pseudo-random seed                        |
| `SYNTHETIC_AS_OF_DATE`             | `2026-09-17` | Fixed simulation snapshot date                  |
| `SYNTHETIC_STORE_COUNT`            | `8`          | Fictional stores                                |
| `SYNTHETIC_SHELVES_PER_STORE`      | `15`         | Shelf/merchandising zones per store             |
| `SYNTHETIC_SUPPLIER_COUNT`         | `30`         | Fictional suppliers                             |
| `SYNTHETIC_PROMOTION_COUNT`        | `200`        | Campaign definitions                            |
| `SYNTHETIC_PLACEMENT_COUNT`        | `6500`       | Distinct product/store placements               |
| `SYNTHETIC_MAX_STORES_PER_PRODUCT` | `4`          | Product distribution cap                        |
| `SYNTHETIC_PROMOTION_RATE`         | `0.15`       | Fraction of placements assigned campaigns       |
| `SYNTHETIC_HIGH_SALES_THRESHOLD`   | `90`         | High sales: at least this many units in 30 days |
| `SYNTHETIC_LOW_SALES_THRESHOLD`    | `15`         | Low sales: at most this many units in 30 days   |

Dates never depend on the current wall clock. For byte-identical results, `generation_timestamp` in output metadata/report is the **declared simulation snapshot time** (midnight UTC on `as_of_date`), clearly labeled by `timestamp_semantics`. Actual execution timestamps are written to structured console logs only. Thus all **10 CSVs, metadata, and the quality report** can reproduce exactly across repeated runs and different output directories.

The metadata records the input CSV SHA-256, seed, configuration, `RETAIL_VERSION`, generation ID, schemas, and per-CSV checksums. `--validate` checks foreign keys and business constraints, regenerates the expected data in memory, and compares every published file byte-for-byte. Changed input bytes, seed, date, rules, config, or edited outputs are detected. Validation never silently removes bad references or rewrites files. Rerunning generation repairs an interrupted output set; manifest/report checks expose incomplete sets.

### Modeling assumptions

- Synthetic shelf groups and price/demand profiles match explicit existing OFF tags using the transparent table in `pipelines/ingestion/retail/rules.py`. Unmatched or missing categories use **General Grocery for shelf organization only**. This run has 1,803 missing product categories; 2,192 products use the fallback because the small profile table does not cover every known category. No product-category inference is performed.
- Price bands vary by profile (e.g. beverages ₹20–220, snacks ₹20–280, cooking oils ₹100–850), with at most ±5% store variation. These are prototype assumptions, not collected retailer prices or package-size valuations. Money uses decimal arithmetic and round-half-up to two places.
- Sales combine a per-product slow/normal/fast baseline, profile demand factor, store variation, facings, bounded noise, and modest promotion lift. Seven-day and preceding 23-day windows are generated separately and added, ensuring `units_sold_7d <= units_sold_30d`. Promotion lift applies only to overlapping days, including past promotions within the sales window.
- Stock uses a controlled mixture targeting 65% healthy, 24% low, 8% critical, and 3% out of stock. Maximum stock is related to facings; reorder levels are below maximum. Current out-of-stock and historical sales are compatible because this is a snapshot, not a stock-movement ledger.
- Shelf capacity is **aggregate unit capacity of a merchandising zone**, not a measured physical shelf plan. Reserved `max_stock` totals fit within capacity, with synthetic headroom. Facing intervals cannot overlap.
- Campaigns use `PERCENTAGE_DISCOUNT`, `CLEARANCE`, or `SEASONAL`, all with percentage-price semantics. Default discounts are 5–25%; 70% of campaigns are active, 20% expired, 10% scheduled. Flat discounts and BOGO are not modeled. Active dates are inclusive; inactive promotions leave current price equal to base price.
- Six randomly selected placement identities deliberately anchor cases A–F. All other rows use controlled variation. The report verifies many additional examples and does not assume every promoted or low-stock item has high sales.
- Image availability and flagged nutrition values are not used to fabricate operational values. The canonical records and their review flags remain intact.

### Verified initial output

Seed `42`, simulation date `2026-09-17`, canonical input checksum beginning `dd7c31309671de751`:

| Dataset                                  |          Rows |
| ---------------------------------------- | ------------: |
| Stores / shelves                         |       8 / 120 |
| Placements / inventory                   | 6,500 / 6,500 |
| Sales / prices                           | 6,500 / 6,500 |
| Suppliers / primary supplier assignments |    30 / 3,000 |
| Promotions / promotion assignments       |     200 / 975 |

Exclusive stock buckets: **4,175 healthy**, **1,576 low**, **527 critical**, **222 out of stock**. The inclusive business condition `stock < reorder_level` matches **2,325** inventory records. Critical means positive stock at or below `max(1, reorder_level // 4)` and below reorder; out-of-stock is zero.

Average 30-day sales: **65.87 units**, range **0–291**. High-sales product/store pairs: **1,512** (≥90); low-sales pairs: **1,183** (≤15). There are **140 active campaigns**, with **682 actively promoted placements (10.49%)**. Across all campaign dates, **975 placements (15%)** and **853 distinct products (28.43%)** have assignments; these are different denominators.

| Case | Rule                                      | Examples |
| ---- | ----------------------------------------- | -------: |
| A    | High sales + below reorder level          |      546 |
| B    | High sales + healthy stock                |      966 |
| C    | Low sales + stock at least 75% of maximum |      354 |
| D    | Active promotion + below reorder level    |      223 |
| E    | Active promotion + high sales             |      187 |
| F    | Out of stock + positive 7-day sales       |      211 |

All foreign-key-like references pass validation. Case counts can overlap, and percentages may differ slightly from 100% after rounding. No database loading, AI calls, or frontend work is included in this milestone.

## Milestone 5: Database Loading

The project owner's expanded Milestone 5 scope includes **PostgreSQL, Neo4j and Qdrant**. See [`docs/milestone-5.md`](docs/milestone-5.md) for schemas, repeatability rules, Gemini documentation verification and measured import counts.

### Local setup

```powershell
# Install the two database drivers added to the existing Python pipeline package.
.\.venv\Scripts\python.exe -m pip install -e ".\pipelines[dev]"

# Start Docker Desktop, then provision isolated project databases.
docker desktop start
npm run db:up

# Load all three databases and prepare the embedding manifest.
npm run db:load

# Verify all rows, relationships, payloads and counts.
npm run db:validate
```

`db:up` creates **`.env.database` only when absent**, with generated local credentials, then starts the Compose services in `docker/compose.databases.yaml`. Existing `.env` contents are preserved. `.env.database` is Git-ignored; do not share it or run commands that print its secrets.

Connection precedence: process environment → `.env.database` → `.env` → non-secret defaults. For an external deployment, omit `.env.database` and supply the documented environment variables. DB credentials are never embedded in scripts or source CSVs.

| Service       | Local address           |
| ------------- | ----------------------- |
| PostgreSQL    | `127.0.0.1:55432`       |
| Neo4j Bolt    | `bolt://127.0.0.1:7687` |
| Neo4j Browser | `http://127.0.0.1:7474` |
| Qdrant REST   | `http://127.0.0.1:6333` |

All published ports bind to loopback. Data persists in named Docker volumes. PostgreSQL uses host port 55432 because this Windows environment rejected binding 5432; the internal database port remains 5432. Override a local port with `npm.cmd run db:up -- --postgres-port 55433` if needed.

To stop the containers while preserving their volumes:

```powershell
docker compose --env-file .env.database -f docker/compose.databases.yaml stop
```

### Configuration and commands

Database variables: `POSTGRES_URL`, `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD`, `NEO4J_DATABASE`, `QDRANT_URL`, `QDRANT_API_KEY`, `QDRANT_COLLECTION`, and `DB_TIMEOUT_SECONDS`.

Embedding contract: `GEMINI_EMBEDDING_MODEL=gemini-embedding-2`, `EMBEDDING_DIMENSION=1536`. Official Google documentation explicitly supports this model/dimension. No embedding API key is needed for this metadata/preparation phase.

```powershell
# Optional staged execution: SQL must be loaded first.
npm.cmd run db:load -- --stage postgresql
npm.cmd run db:load -- --stage neo4j
npm.cmd run db:load -- --stage qdrant

# Offline automated tests.
npm run test:databases

# Actual server parity, repeated loading and rolled-back constraint tests.
npm run test:databases:live

# Complete normal project check (live tests are opt-in).
npm run check
```

Loaders reuse the canonical and synthetic schemas and validators; they **never invoke data generators** or modify Milestones 1–4 outputs. PostgreSQL upserts and Neo4j MERGE run transactionally, with snapshot guards. Qdrant uses insert-only writes for missing points and preserves existing vectors. A changed source fingerprint or vector configuration is rejected rather than silently replacing data; use a separate database/collection or an explicitly designed future migration for a new snapshot.

### Outputs and measured state

- PostgreSQL: 3,000 products, 786 categories, 546 brands, all 10 retail CSV tables, 6,485 product-category links and 3,329 product-brand links.
- Neo4j: 4,690 business nodes and 20,409 relationships, plus one load metadata node. Promotion edges retain store/placement scope.
- Qdrant at Milestone 5 completion: 3,000 product payload points, ten verified payload indexes, and named `text`/`image` cosine slots configured at 1536 dimensions. Vector slots were initially empty; the subsequent embedding worker populates them with real provider responses.
- Qdrant requires UUID/integer storage addresses. Deterministic UUIDv5 addresses are derived from `OFF_<barcode>`; the original `product_id` remains in every payload and is the cross-database join key.
- New manifest: `data/embeddings/product_embedding_manifest.jsonl`, with 3,000 text and 2,035 valid JPEG/PNG image jobs. Cache keys bind source bytes, modality, model, dimension and preprocessing. Provider execution, quotas, retries and completion caching are future embedding work.
- New reports: `data/reports/database_loading.json` and `database_validation.json`, containing actual counts, parity results, source checksums and explicit failures. Generated manifests/reports are Git-ignored.

## Gemini Embedding 2: Offline Worker

This continues with the original plan's embedding stage after Neo4j/Qdrant setup was brought forward into Milestone 5. The existing 5,035-job manifest supplies 3,000 text jobs and 2,035 image jobs. No new dependency is required.

```powershell
# Plan locally without API calls or writes.
npm.cmd run embed:products -- --plan

# Generate or resume real embeddings. Requires GEMINI_API_KEY and running Qdrant.
npm run embed:products

# Verify vectors and cache without Gemini calls or vector writes.
npm.cmd run embed:products -- --validate

# Inspect actual progress and request counts.
npm.cmd run embed:products -- --inspect-report

# Focused tests and complete project check.
npm run test:embeddings
npm run check
```

Use `--limit 2` for a bounded text/image probe, `--modality text|image` to select work, `--cache-only` to recover/upload existing results without Gemini calls, and `--retry-failed` to retry quarantined failures. Limits count jobs, not products. A partial run is labeled partial scope and does not claim full completion.

The worker validates the prepared source snapshot and Qdrant payloads before submitting work. Gemini batches contain independent requests, at most 32 jobs/six images, with `autoTruncate=false`, configurable throttling, timeouts, and bounded retry handling. Vector counts, dimensions, finite values and nonzero norms are checked. Actual provider usage is recorded when available.

Returned vectors are atomically committed to the local SQLite cache before any Qdrant upload. The worker updates only the intended named vectors, reads them back, and stores per-modality cache-key provenance markers. Completed results are skipped; failed uploads resume from cache; known remote embeddings can restore a lost cache. Unknown/conflicting vectors are never overwritten.

Configuration is documented in `.env.example` and [`docs/milestone-7.md`](docs/milestone-7.md). The API key stays in environment configuration. The local journal is `data/embeddings/embedding_cache.sqlite3`; progress and validation reports are under `data/reports/`. All are Git-ignored. The source CSVs and preparation manifest remain read-only.

## Milestone 5B: Existing-Vector Retrieval Validation

The current verified checkpoint contains **1,148 text + 838 image embeddings**. **3,049 jobs remain**. Gemini reported a 1,000-request/day free-tier quota and an earliest retry time of **8 December 2026, 08:00 UTC / 13:30 IST**. Do not make provider calls before that time.

```powershell
# Audit all manifest/cache/Qdrant jobs and test retrieval without Gemini calls.
npm run validate:retrieval

# Focused regression tests.
npm run test:retrieval
npm run test:embeddings

# Resume only after the provider retry time; reuse completed embeddings.
npm run embed:products
```

The validator uses cached description/image vectors as query examples: same-modality self-search, self-excluded neighbors, and text↔image searches. The default run performs 120 exact-vector queries and validates 600 returned IDs against PostgreSQL, with an independent cosine reference and tie-aware ranking checks. Full source/cache/point checksums and contents remain unchanged.

Measured paired-source diagnostics: text→image same-product Top-1 **14/20**, Top-5 **19/20**; image→text **14/20** and **17/20**. These are partial-corpus diagnostics using already embedded products, not fresh-question or shelf-recognition accuracy. See [`docs/milestone-5b.md`](docs/milestone-5b.md) for complete results and limitations.

Reports: `data/reports/retrieval_validation.json` and `data/reports/embedding_job_coverage.jsonl`. Manifest `pending` fields remain preparation-time values; the coverage report joins actual completion from the cache and Qdrant. Validation succeeds when existing data/search operations are consistent while explicitly reporting `full_manifest_complete=false`.

Worker `0.7.2` enforces saved cooldowns before **any** Gemini request, persists them separately during generation, and uploads recoverable cached results before trying uncached jobs. This avoids repeated generation and premature calls after a restart. Validation never clears the saved generation checkpoint.

## Milestone 6: Multimodal Retrieval

`POST /api/v1/retrieval` on the backend accepts **text, image, image+text, or an exclusive catalog product reference**, then returns ranked candidates with fused evidence from all three stores. See [`docs/milestone-6.md`](docs/milestone-6.md) for the full contract.

```powershell
# With databases running (npm run db:up) and services started (npm run dev):
#   POST http://127.0.0.1:4000/api/v1/retrieval
#   {"reference":{"product_id":"OFF_0011110605870","modality":"text"},"top_k":5}
#   {"text":"chocolate biscuits","filters":{"store_id":"STORE_001"}}
#   {"image":{"mime_type":"image/jpeg","data_base64":"..."}}
```

- The AI service `POST /embeddings/query` resolves query vectors from a durable local cache, reuses byte-identical catalog image embeddings, and only then calls Gemini — always gated by the persisted cooldown (currently until 2026-12-08 08:00 UTC). Fresh text/image queries return `429 EMBEDDING_COOLDOWN` with `Retry-After` while paused; catalog `reference` queries need no provider call.
- Optional `filters` scope results by store, shelf, stock status and active promotions; unknown scopes fail before any vector work.
- Each candidate carries canonical product data, per-placement synthetic retail rows (stock/sales/prices/promotions), supplier, verified Neo4j relationships, per-channel cosine evidence, explicit `missing_data`, and `sources` traceability. RRF ranking scores are labeled `uncalibrated_retrieval_support` — never recognition accuracy.
- Verified live on 7 December 2026: reference retrieval returned `status=ok` with SQL+graph+vector evidence; cooldown, pending-embedding, and invalid-input paths all behaved as specified. `npm run check` passed (250 tests).

## API Contract

The backend contract is in [`docs/openapi.yaml`](docs/openapi.yaml).

Health response example:

```json
{
  "status": "ok",
  "service": "backend",
  "version": "0.1.0",
  "timestamp": "2026-09-16T12:00:00.000Z"
}
```

## Repository Layout

```text
RetailVision/
|-- frontend/          React browser application
|-- backend/           Express orchestration API
|-- ai-service/        FastAPI AI boundary
|-- pipelines/        Offline ingestion package and focused tests
|-- data/             Generated raw/processed data and reports (Git-ignored)
|-- docs/              API documentation
|-- .env.example       Environment variable template
|-- AGENTS.md          Concise context for future engineering sessions
|-- PROJECT_SPEC.md    Architecture and implementation contract
`-- package.json       npm workspace and root commands
```

Model and additional pipeline directories will be added when their milestones begin.

## Next Milestone

Vision inference (YOLO/PaddleOCR), grounded-answer generation and any frontend retrieval UI require explicit project-owner confirmation. Basic Neo4j/Qdrant storage setup from the original later milestone plan was brought forward into the expanded Milestone 5 request; Milestone 6 added the unified retrieval API on top of it.
