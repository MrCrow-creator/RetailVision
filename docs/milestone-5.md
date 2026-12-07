# Milestone 5: Database Loading and Integration

The project owner's expanded Milestone 5 scope includes PostgreSQL, Neo4j and Qdrant storage setup. Existing canonical and synthetic datasets are read-only inputs. Basic Neo4j/Qdrant infrastructure from the original later milestone plan is included here; embedding generation and retrieval remain separate work.

## Implemented contracts

### PostgreSQL

- Migration: `pipelines/ingestion/databases/migrations/001_initial.sql`.
- Loader: `pipelines/ingestion/databases/postgres.py` using psycopg 3.
- All 43 canonical product fields are retained. Structured lists/objects use JSONB; barcodes and IDs remain text. Normalized category/brand IDs use the existing canonical strings rather than invented mappings. Missing categories do not become General Grocery product categories.
- Fifteen business tables live in schema `retailvision`, with primary keys, unique constraints, fifteen foreign keys, check constraints, and relationship/search indexes. `dataset_state` records the synthetic metadata, simulation date, and source fingerprint; `schema_migrations` records the SQL migration checksum.
- Composite foreign keys bind inventory/promotions to the exact `(placement_id, product_id, store_id, shelf_id)` tuple. Sales/prices reference a placed `(product_id, store_id)` pair. Every operational row has a checked `is_synthetic=true` field.
- Migrations and all source rows load within one transaction, serialized by a PostgreSQL advisory lock. `INSERT ... ON CONFLICT` makes the same snapshot repeatable. A different source fingerprint is rejected rather than mixing versions or deleting existing records. New dataset replacement needs an explicit future migration policy or a separate database.
- Validation reads back every row and compares all values against typed source records, not only counts. PostgreSQL errors abort the transaction. Migration checksum drift is rejected.

### Neo4j

- Constraints/index: `pipelines/ingestion/databases/migrations/001_graph.cypher`.
- Loader/projection: `neo4j.py` and `graph_model.py` in the same package.
- Nodes: Product, Category, Brand, Store, Shelf, Supplier, Promotion. Canonical IDs remain node properties; an additional namespaced `RVEntity.key` supports uniform lookup.
- Relationships: HAS_PRODUCT, BELONGS_TO, SUPPLIES, LOCATED_ON, LOCATED_IN, HAS_PROMOTION.
- Graph records are projected from PostgreSQL rows only after SQL/source parity succeeds. All loaded node properties, edge endpoints, edge keys, and relationship context are checked against that SQL projection.
- `LOCATED_ON` and `HAS_PROMOTION` retain placement/store/shelf context. A product promoted in one store is not globally promoted. Synthetic store/shelf/supplier/promotion entities and operational edges are explicitly labeled synthetic.
- Stock, prices, sales and discount numbers stay in PostgreSQL. Graph data provides relationships, not an alternative numerical source of truth.
- Constraint-backed MERGE operations run in one managed graph transaction, using UNWIND batches. An RVLoad marker binds the graph to the dataset fingerprint. Repeated loading does not duplicate nodes or relationships.

### Qdrant and embedding preparation

- Collection: `retailvision_products` (configurable).
- Named vector slots: `text` and `image`, each **1536 dimensions**, **Cosine** distance by default.
- **3,000 actual product payload points, zero populated embedding vectors.** Empty named-vector maps are supported; no zero/random/dummy vectors are generated. There is no semantic-search result until real embeddings are populated.
- Qdrant accepts uint64/UUID point addresses, not `OFF_...` strings. The loader uses a deterministic UUIDv5 storage-address adapter derived from `product_id`. The canonical `product_id` is retained verbatim in every payload and remains the cross-database identity; the UUID is not a new product identifier.
- Payload fields include product ID, barcode, name, normalized brands/categories, source, image availability/path, nutrition-review flag, model, dimension and snapshot ID. Ten keyword/boolean/integer payload indexes are verified against the running server.
- Collection/dimension/index mismatches fail without recreation. Existing points are validated and left untouched; new points use Qdrant 1.17 `insert_only`. Metadata reloads therefore preserve any vectors populated by a future embedding worker.
- `data/embeddings/product_embedding_manifest.jsonl` contains **3,000 text jobs + 2,035 image jobs**. Each has a stable cache key incorporating product ID, content/image checksum, modality, model, dimension and preprocessing version. Image bytes are verified against canonical SHA-256. JPEG/PNG are eligible; other formats are not scheduled without a future explicit conversion step.
- Manifest jobs have one input per embedding and separate text/image vector names. They do not combine unrelated products into an aggregated embedding. Text uses the documented `title: ... | text: ...` retrieval-document format.
- The manifest is preparation, not an implemented provider worker. Token counting/enforcement, provider batching, rate limits, retries, completion caching and vector writes belong to the embedding implementation. No Gemini/OpenAI credentials or paid calls were needed here.

## Verified provider documentation

Checked the official [Gemini API embedding documentation](https://ai.google.dev/gemini-api/docs/embeddings) during this milestone:

- Stable model code: `gemini-embedding-2`.
- Supported output sizes: 128–3072; recommended 768, **1536**, 3072.
- Default output size: 3072; reduced dimensions are explicitly requested via `output_dimensionality` and automatically normalized by Embedding 2.
- Text limit: 8192 input tokens. Image limit: six images/request; JPEG and PNG supported.
- `task_type` from Embedding 1 is not supported for Embedding 2; use the documented text instruction/format instead.

This verifies the public model contract, not account-specific quota/permission or a completed embedding API call. The configuration fails on an unverified model name or unsupported dimension.

Qdrant references: [named/optional vectors and point updates](https://qdrant.tech/documentation/manage-data/points/) and [vector configuration](https://qdrant.tech/documentation/manage-data/vectors/).

## Actual imported counts

Verified against running PostgreSQL 17.6, Neo4j 5.26.0 Community, and Qdrant 1.17.0 containers.

| PostgreSQL table   |  Rows |
| ------------------ | ----: |
| products           | 3,000 |
| categories         |   786 |
| brands             |   546 |
| product_categories | 6,485 |
| product_brands     | 3,329 |
| stores             |     8 |
| shelves            |   120 |
| suppliers          |    30 |
| promotions         |   200 |
| placements         | 6,500 |
| inventory          | 6,500 |
| sales              | 6,500 |
| prices             | 6,500 |
| product_suppliers  | 3,000 |
| product_promotions |   975 |

Neo4j business nodes: **4,690**, plus one RVLoad metadata node:

| Label     | Nodes | Relationship            |      Edges |
| --------- | ----: | ----------------------- | ---------: |
| Product   | 3,000 | HAS_PRODUCT             |      3,329 |
| Category  |   786 | BELONGS_TO              |      6,485 |
| Brand     |   546 | SUPPLIES                |      3,000 |
| Store     |     8 | LOCATED_IN              |        120 |
| Shelf     |   120 | LOCATED_ON              |      6,500 |
| Supplier  |    30 | HAS_PROMOTION           |        975 |
| Promotion |   200 | **Total relationships** | **20,409** |

Neo4j has fifteen uniqueness constraints and a barcode lookup index. Qdrant has **3,000 payload points, ten payload indexes, zero text vectors and zero image vectors**.

## Validation and operational boundaries

### Completion verification

Measured during the completed integration run:

| Check                               | Result                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Offline database tests              | 20 passed                                                                                             |
| Live database tests                 | 11 passed                                                                                             |
| Full `npm run check`                | Passed: 160 normal tests, builds, linting and formatting                                              |
| Live-test behavior in normal checks | 11 intentionally skipped; all passed separately above                                                 |
| Repeat loading                      | Two full loads plus validation produced identical database counts/content                             |
| SQL constraints                     | 15 business primary keys and 15 validated foreign keys confirmed                                      |
| Constraint rejection / schema drift | Invalid SQL/graph operations rejected; removed-FK drift detected inside rolled-back test transactions |
| Source protection                   | All canonical/retail input checksums unchanged                                                        |
| Provider calls                      | 0                                                                                                     |

The actual service-validation evidence is retained in the generated `database_loading.json` and `database_validation.json` reports.

- `npm run test:databases`: offline tests for configuration, identity adapters, graph scopes, workload cache keys, image integrity, Qdrant drift detection, and preservation of existing vectors.
- `npm run test:databases:live`: opt-in actual server tests. Load all stores twice, compare counts/content, validate all three services, and attempt invalid SQL/graph writes. Constraint probes always roll back, including if an expected constraint is absent.
- `npm run db:validate`: validates current PostgreSQL content, SQL↔Neo4j parity, Qdrant configuration/payloads, and manifest bytes. It reads databases but writes a new validation report; it does not rewrite source files or repair database data.
- `npm run check`: all normal project tests/builds/lint/format checks. Live tests are intentionally skipped unless explicitly requested, so ordinary checks do not require running databases.
- Reports: `data/reports/database_loading.json` and `database_validation.json`. Partial failures record the failed stage, type and driver code. Driver exception text/connection secrets are not serialized.
- There is no distributed transaction across the three stores. Each store has its own atomic boundary; partial failure is explicit in the report and the same snapshot can be rerun safely. Completion requires all three parity checks.
- Source canonical checksum remains `dd7c31309671de751e3b022aeb8536ed0b511e2da34b7f8accb8361d2dce426d`.
- Dataset fingerprint: `cb46791bae0de396d9b909e2bdb76f8530b90cd9b21b60aa2cfc10c28a614fff`.
- Synthetic operational dates remain anchored to **2026-09-17** in `dataset_state.metadata`; current prices must not be interpreted as live market prices on the wall-clock date.
