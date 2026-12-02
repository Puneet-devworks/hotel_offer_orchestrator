# Hotel Offer Orchestrator

An Express API starts a Temporal workflow for each uncached hotel search. The worker calls two supplier HTTP endpoints concurrently through separate Temporal activities and returns offers plus partial failure metadata. Redis stores offers in a sorted set by price; every price limit uses `ZRANGEBYSCORE` on the server. A Lua script replaces the sorted set and metadata atomically, including empty results. Complete results live for `CACHE_TTL_SECONDS`; partial results use `PARTIAL_CACHE_TTL_SECONDS`.

API: `GET /api/hotels?city=delhi`. Optional inclusive `minPrice` and `maxPrice` bounds are applied with Redis `ZRANGEBYSCORE`, including on a cold cache. No dates or guest count are required. Swagger UI: [`https://hotelofferorchestrator-production.up.railway.app/docs`](https://hotelofferorchestrator-production.up.railway.app/docs), or `/docs` on localhost. It uses a relative OpenAPI server URL so Try it out targets the host serving Swagger.

The mock HTTP endpoints `GET /supplierA/hotels?city=delhi` and `GET /supplierB/hotels?city=delhi` return the assessment fixtures with hotelId, name, price, city, and commissionPct. Unknown cities return an empty array. The workflow deduplicates normalized hotel names and retains the cheapest complete offer. Delhi returns five hotels: Holtin (Supplier B, 5340, 20%), Radison (Supplier A, 5900, 13%), Taj (Supplier B, 8500, 18%), Hyatt (Supplier A, 7200, 12%), and Marriott (Supplier B, 7800, 15%).

Responses are plain arrays containing only `name`, `price`, `supplier`, and `commissionPct`. Headers: `X-Cache: hit|miss`, `X-Partial-Result: true|false`, and `X-Failed-Suppliers` (comma-separated supplier names). Cache keys use `hotels:v2` to isolate the old format; bounds are excluded from cache identity. Failed suppliers preserve partial results and the shorter TTL.

Import [the Postman collection](./postman/Hotel-Offer-Orchestrator.postman_collection.json), set `baseUrl`, and run the Delhi, price-range, unknown-city, supplier-outage, exact-boundary, and invalid-range requests. To exercise failure simulation locally, start `npm run dev` (or the development Compose stack) and execute the supplier-outage scenario with `simulateSupplierDown=supplierB`; production rejects this simulation. It uses a separate cache entry. Run the filtered request first on a fresh v2 cache to exercise a cold-cache search.

## Option A: Docker-free local development

Install Node.js 22 LTS and the [Temporal CLI](https://docs.temporal.io/cli). On Windows, download the [Windows amd64](https://temporal.download/cli/archive/latest?platform=windows&arch=amd64) or [Windows arm64](https://temporal.download/cli/archive/latest?platform=windows&arch=arm64) archive, extract `temporal.exe`, and add its folder to `PATH`. Verify with `temporal --version`.

Create an Upstash Redis database and copy `.env.example` to `.env`. Replace `REDIS_URL` with its Redis TCP TLS URL (`rediss://default:<password>@<host>.upstash.io:6379`), not its REST URL. Keep the prefix for development. Start Temporal in one terminal:

```sh
temporal server start-dev
```

In another terminal:

```sh
npm ci
npm run dev
```

`npm run dev` starts the API and worker with `tsx` watch mode. They both load `.env`. No local Docker, PostgreSQL, or Redis installation is needed. The Temporal development UI is at `http://localhost:8233`.

## Option B: Self-contained Docker Compose

```sh
docker compose up --build
```

This starts the API, worker, Temporal Server, PostgreSQL, Redis, and Temporal UI. No cloud account or `.env` file is needed. API and Swagger UI are at `http://localhost:8080` and `http://localhost:8080/docs`; Temporal UI is at `http://localhost:8088`. Containers use `redis`, `temporal`, `postgres`, and `api` DNS names. To use Upstash intentionally, set `COMPOSE_REDIS_URL` to a Redis TCP TLS URL before starting Compose; the default is the local Redis container. Never use `FLUSHDB` or `FLUSHALL` against a shared database.

## Option C: Railway with Upstash

Create a private Railway PostgreSQL service with a persistent volume. Deploy a self-hosted Temporal Server using `temporalio/auto-setup:1.25.2` and the private PostgreSQL connection (`DB=postgres12`, `DB_PORT=5432`, `POSTGRES_USER`, `POSTGRES_PWD`, `POSTGRES_SEEDS`). Keep PostgreSQL and Temporal gRPC private. Deploy two services from this repository's Dockerfile, one with start command `npm run start:api` and the other with `npm run start:worker`. Give only the API a public HTTPS domain. Configure both services with the variables in `.env.railway.example`, replacing placeholders with the private Temporal and API service addresses and the Upstash Redis TCP TLS URL. Use Railway private DNS (`*.railway.internal`) for `TEMPORAL_ADDRESS` and `SUPPLIER_BASE_URL`; the worker must reach the API's supplier fixture endpoints. Do not publish the Upstash URL, PostgreSQL port, or Temporal gRPC port.

The Dockerfile builds both services from the same source. Swagger UI uses relative paths and works through the API's Railway HTTPS domain at `/docs`. Railway service names and private hostnames depend on the names you assign; update the example accordingly. For a long-running production Temporal service, arrange persistent PostgreSQL storage, backups, and appropriate access controls.

## GitHub Codespaces and verification

Open the repository in a Codespace. The dev container installs Node.js 22, Docker-in-Docker with Compose, and npm dependencies. Ports 8080, 8088, and 8233 are forwarded privately. In the Codespace terminal run:

```sh
npm run build
npm run test
npm run lint
npm run typecheck
docker compose config
docker compose up --build -d --wait
curl 'http://localhost:8080/api/hotels?city=delhi&minPrice=5000&maxPrice=7000'
docker compose down -v
```

The GitHub Actions workflow builds the same Compose stack, executes a Temporal search, then checks cache and price filtering. `docker compose down -v` removes only the disposable Compose volumes. It does not touch Upstash.

To verify a real Redis endpoint separately, set the variables from an environment template, then run `npm run test:redis`. The script checks PING, `MULTI`/`EXEC`, Lua `EVAL`, TTL, empty replacement, and `ZRANGEBYSCORE` using a unique `hotel-orchestrator:test:<uuid>` namespace. It deletes only the three keys it creates. Run it with an Upstash `rediss://` URL to verify TLS compatibility using your own credentials. [Upstash's Redis compatibility reference](https://upstash.com/docs/redis/overall/compatibility) documents native Redis TCP and Lua support.

## Environment variables

| Variable | Purpose | Local / Compose example |
| --- | --- | --- |
| `NODE_ENV` | Runtime and key prefix environment (`development`, `test`, `production`) | `development` |
| `PORT` | Express listen port | `8080` |
| `REDIS_URL` | ioredis TCP URL; `redis://` or verified-TLS `rediss://` | `rediss://default:<password>@<host>.upstash.io:6379` / `redis://redis:6379` |
| `REDIS_KEY_PREFIX` | Namespace for Redis keys; include `NODE_ENV` as a segment (`dev` is accepted for development) | `hotel-orchestrator:dev` / `hotel-orchestrator:development:docker` |
| `TEMPORAL_ADDRESS` | Temporal gRPC host and port | `localhost:7233` / `temporal:7233` |
| `TEMPORAL_NAMESPACE` | Temporal namespace | `default` |
| `TEMPORAL_TASK_QUEUE` | Shared API/worker task queue | `hotel-search-queue` |
| `SUPPLIER_BASE_URL` | Base URL for local supplier endpoints | `http://localhost:8080` / `http://api:8080` |
| `CACHE_TTL_SECONDS` | Complete result TTL | `300` |
| `PARTIAL_CACHE_TTL_SECONDS` | Partial result TTL | `15` |
| `LOG_LEVEL` | Configured log level | `debug` / `info` |
| `COMPOSE_REDIS_URL` | Optional Compose-only override of local Redis | unset |

Do not commit `.env` or credentials. API and worker validate configuration at startup and PING Redis. Redis connection attempts and command duration are bounded; TLS certificate verification remains enabled for `rediss://`. The cache uses standard Redis `EVAL`, `DEL`, `ZADD`, `EXPIRE`, `SET EX`, `GET`, and `ZRANGEBYSCORE` commands. Integration verification against Upstash needs a valid Redis TCP URL; unit tests and default Compose do not.

## Scripts

`npm run dev:api`, `npm run dev:worker`, and `npm run dev` start local watch processes. `npm run build`, `npm run start:api`, and `npm run start:worker` build or run production JavaScript. `npm run test`, `npm run lint`, `npm run typecheck`, and optional `npm run test:redis` validate the code.

