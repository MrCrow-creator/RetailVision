# Docker deployment (local stack)

Three images containerize the app; databases stay in `docker/compose.databases.yaml`.

| Image | Dockerfile | Port | Role |
|---|---|---|---|
| `retailvision-frontend` | `Dockerfile.frontend` | 80 → host 8080 | Vite build served by nginx; `/api` proxied to backend |
| `retailvision-backend` | `Dockerfile.backend` | 4000 | Express API (compiled `dist/`) |
| `retailvision-ai-service` | `Dockerfile.ai-service` | 8000 | FastAPI query-embedding boundary |

## Run

```powershell
# 1. databases (once)
npm run db:up

# 2. app stack — interpolation needs .env.database for DB credentials
docker compose --env-file .env.database -f docker/compose.app.yaml up -d --build

# 3. open
#    http://localhost:8080          (landing + workspace)
```

The compose file joins the external `retailvision-databases_default` network, so
`postgres`, `neo4j`, and `qdrant` resolve by service name. `ai-service` mounts the
repo `data/` directory at `/data` (`OFF_DATA_DIR`) so query-embedding caches,
persisted cooldowns, and the single-run lock survive restarts.

## Notes

- `POSTGRES_URL` is rebuilt inside compose with the container port `5432`
  (`POSTGRES_PORT` in `.env.database` is the *host* port — do not reuse it).
- If `POSTGRES_PASSWORD` contains URL-reserved characters (`@`, `:`, `/`, `%`),
  percent-encode it in the generated URL or switch to discrete `PG*` settings.
- Secrets come from `../.env` and `../.env.database` via `env_file`; never bake
  them into images.
- ECS migration path: same three images → ECR; databases → RDS/Aura/Qdrant Cloud
  or ECS services; replace compose networking with service discovery/AWS Cloud Map.
