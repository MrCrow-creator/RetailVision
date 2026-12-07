# RetailVision Demo Kit

Open http://127.0.0.1:5173/workspace — everything below is verified against the live pipeline.

## Product images (positive tests — these ARE in the index)

| File                    | Product                                           | Suggested query                                            |
| ----------------------- | ------------------------------------------------- | ---------------------------------------------------------- |
| `orzo.jpg`              | Orzo — Trader Joe's (`OFF_00030298`)              | "What product is this, and is it in stock?"                |
| `bison-ground.jpg`      | Natural Ground Bison (`OFF_0011110605870`)        | "Is this product in stock, and what does it cost?"         |
| `bison-sirloin.jpg`     | Natural Bison Sirloin Steak (`OFF_0011110604309`) | "What are this product's ingredients and nutrition facts?" |
| `bison-chuck-roast.jpg` | Natural Chuck Roast Bison (`OFF_0011110604286`)   | "Compare prices of available products"                     |

## Negative tests (honest limitations — use if asked about robustness)

| File                | Expected behavior                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `face-negative.jpg` | Returns low-similarity produce matches (~0.64 cosine). UI labels them as unverified similarity matches — NOT product identification. |
| `shoe-negative.jpg` | Same — best-guess similarity only.                                                                                                   |

## Text-only questions (no image needed)

- "Is Simple Truth Natural Ground Bison in stock, and what does it cost?" → answered, cites `OFF_0011110605870`
- "How much does Natural Bison Sirloin Steak cost?"
- "What products contain bison?"

## Talking points

- Every answer cites `OFF_` product IDs + source chips (PostgreSQL / Neo4j / Qdrant).
- Stock/price values are labeled **synthetic snapshot data**.
- Similarity scores are retrieval signals, never recognition accuracy.
- Grounding is structural (source IDs verified); semantic entailment is not guaranteed.
