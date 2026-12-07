import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import { AnswerService } from "./answer/service.js";
import { createLogger } from "./lib/logger.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";
import { createAnswerRouter, type AnswerApi } from "./routes/answer.routes.js";
import { createHealthRouter } from "./routes/health.routes.js";
import { createRetrievalRouter } from "./routes/retrieval.routes.js";
import {
  createRetrievalService,
  type RetrievalApi,
  type RetrievalConfig,
} from "./retrieval/service.js";
import { createGroqProvider, DEFAULT_GROQ_BASE_URL, DEFAULT_GROQ_MODEL } from "./answer/groq.js";
import type { GroqConfig } from "./answer/groq.js";

interface CreateAppOptions {
  frontendOrigin?: string;
  aiServiceUrl?: string;
  aiHealthTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Logger;
  retrievalService?: RetrievalApi;
  retrievalConfig?: Partial<RetrievalConfig>;
  answerService?: AnswerApi;
  groqConfig?: Partial<GroqConfig>;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  const logger = options.logger ?? createLogger("info");

  app.disable("x-powered-by");
  app.use(pinoHttp({ logger }));
  app.use(helmet());
  app.use(
    cors({
      origin: options.frontendOrigin ?? "http://localhost:5173",
      methods: ["GET", "POST"],
    }),
  );
  app.use(express.json({ limit: "8mb" }));
  const retrieval =
    options.retrievalService ??
    createRetrievalService(
      {
        aiServiceUrl: options.aiServiceUrl ?? "http://127.0.0.1:8000",
        qdrantUrl: "http://127.0.0.1:6333",
        qdrantKey: "",
        collection: "retailvision_products",
        model: "gemini-embedding-2",
        dimension: 1536,
        timeoutMs: 120_000,
        postgresUrl: "",
        neo4jUri: "bolt://127.0.0.1:7687",
        neo4jUser: "neo4j",
        neo4jPassword: "",
        neo4jDatabase: "neo4j",
        ...options.retrievalConfig,
      },
      options.fetchImpl,
    );
  app.locals.closeRetrieval = () => retrieval.close?.();
  app.use("/api/v1/retrieval", createRetrievalRouter(retrieval));

  const answer =
    options.answerService ??
    new AnswerService(
      {
        retrieval,
        provider: createGroqProvider(
          {
            apiKey: "",
            model: DEFAULT_GROQ_MODEL,
            baseUrl: DEFAULT_GROQ_BASE_URL,
            timeoutMs: 30_000,
            ...options.groqConfig,
          },
          options.fetchImpl,
        ),
      },
      {
        // Groq on_demand tier allows ~8k TPM; keep packets and completions small.
        context: { maxCandidates: 3, maxSerializedBytes: 14_000 },
        maxOutputTokens: 3072,
      },
    );
  app.use("/api/v1/answer", createAnswerRouter(answer));

  app.use(
    "/api/v1/health",
    createHealthRouter({
      aiServiceUrl: options.aiServiceUrl ?? "http://127.0.0.1:8000",
      aiHealthTimeoutMs: options.aiHealthTimeoutMs ?? 2000,
      fetchImpl: options.fetchImpl,
    }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
