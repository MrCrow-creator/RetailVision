import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const rootEnvPath = fileURLToPath(new URL("../../../.env", import.meta.url));
const databaseEnvPath = fileURLToPath(new URL("../../../.env.database", import.meta.url));
dotenv.config({ path: databaseEnvPath, quiet: true });
dotenv.config({ path: rootEnvPath, quiet: true });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  BACKEND_HOST: z.string().min(1).default("127.0.0.1"),
  BACKEND_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  FRONTEND_ORIGIN: z.url().default("http://localhost:5173"),
  AI_SERVICE_URL: z.url().default("http://127.0.0.1:8000"),
  AI_HEALTH_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2000),
  RETRIEVAL_TIMEOUT_MS: z.coerce.number().int().min(100).max(180_000).default(120_000),
  POSTGRES_URL: z.string().default(""),
  NEO4J_URI: z.string().default("bolt://127.0.0.1:7687"),
  NEO4J_USERNAME: z.string().default("neo4j"),
  NEO4J_PASSWORD: z.string().default(""),
  NEO4J_DATABASE: z.string().default("neo4j"),
  QDRANT_URL: z.url().default("http://127.0.0.1:6333"),
  QDRANT_API_KEY: z.string().default(""),
  QDRANT_COLLECTION: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,62}$/)
    .default("retailvision_products"),
  GEMINI_EMBEDDING_MODEL: z
    .string()
    .default("gemini-embedding-2")
    .transform((v) => v || "gemini-embedding-2"),
  EMBEDDING_DIMENSION: z.coerce.number().int().min(128).max(3072).default(1536),
  GROQ_API_KEY: z.string().default(""),
  GROQ_MODEL: z
    .string()
    .default("openai/gpt-oss-120b")
    .transform((v) => v || "openai/gpt-oss-120b"),
  GROQ_BASE_URL: z.url().default("https://api.groq.com/openai/v1"),
  GROQ_TIMEOUT_MS: z.coerce.number().int().min(100).max(180_000).default(30_000),
  GROQ_REASONING_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
});

const result = envSchema.safeParse(process.env);

if (!result.success) {
  const details = result.error.issues
    .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
    .join("; ");
  throw new Error(`Invalid backend environment configuration: ${details}`);
}

export const env = result.data;
