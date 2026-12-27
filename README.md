# ReleaseCheck

A release checklist tool. Create releases, tick off their steps, and the status updates itself.

**Stack:** React, Vite, TypeScript, GraphQL Yoga on Express and Node.js, PostgreSQL, Docker.

**Live app:** https://frontend-five-nu-jg67hed5to.vercel.app

**Live API:** https://releasecheck-kfmq.onrender.com/graphql

## Run locally

Requires Docker and Node.js 22.18 or later.

```bash
npm start
```

This starts the database, API and interface together. It opens Docker if it is not running, and tells you if it is not installed. The first start takes longer because it downloads and installs everything.

Open the address it prints, usually http://localhost:5173. The GraphQL API is at http://localhost:4000/graphql.

Ctrl+C stops the interface. To stop the API and database too:

```bash
npm stop
```

To run the API outside Docker (start the interface with `npm run dev` in `frontend/`):

```bash
docker compose stop api
docker compose up -d db
cd backend
cp .env.example .env
npm install
npm run dev
```

### Tests

The API tests need the database running. They use a temporary schema and never touch existing releases.

```bash
docker compose up -d db
cd backend
npm install
npm test
```

## API

All data goes through `POST /graphql`. `GET /health` returns `{"status":"ok"}` when the server is up.

| Operation | Type | Purpose |
| --- | --- | --- |
| `releases` | Query | List all releases, ordered by date |
| `release(id)` | Query | Get one release, or `null` if it does not exist |
| `steps` | Query | List the fixed steps |
| `createRelease(input)` | Mutation | Create a release from `name`, `date` and optional `additionalInfo` |
| `updateAdditionalInfo(id, additionalInfo)` | Mutation | Update or clear the additional info |
| `setStepCompleted(id, stepId, completed)` | Mutation | Check or uncheck a step |
| `deleteRelease(id)` | Mutation | Delete a release. Returns `false` if it did not exist |

Example:

```bash
curl http://localhost:4000/graphql -H 'content-type: application/json' -d '{"query":"{ releases { id name date status } }"}'
```

Expected errors carry an `extensions.code` of `BAD_USER_INPUT` or `NOT_FOUND`.

## Database schema

One table, `releases`:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key, generated |
| `name` | `text` | Required |
| `date` | `timestamptz` | Required |
| `additional_info` | `text` | Optional |
| `completed_steps` | `text[]` | IDs of completed steps, empty by default |
| `created_at` | `timestamptz` | Set on creation |

The API creates the table on startup if it does not exist.

## Design decisions

- **Steps live in code.** They are the same for every release, so a table would add a join for no benefit. Each release stores only the IDs of its completed steps. IDs keep stored data valid if a label or the order changes.
- **Status is computed, never stored.** It cannot get out of sync with the steps.
- **Setting a step instead of toggling it.** The client sends the wanted state, so a repeated request is harmless. The update is a single SQL statement, so simultaneous changes to different steps are all kept.
- **Steps save immediately, notes save with a button.** A checkbox is one complete action, while notes are typed over time. The page shows when notes are unsaved.
- **Name and date are fixed after creation.** The requirements only call for updating the additional info.
- **Dates are stored in UTC** and shown in the browser's timezone.
- **Express with GraphQL Yoga.** Express is a familiar base for routes and middleware, and Yoga handles everything under `/graphql`.
- **Plain SQL, no ORM.** With one table and six queries, an ORM would add more than it removes.
- **Few dependencies.** Node runs TypeScript directly and has a test runner, so the backend needs no build step. The interface uses `fetch` and hash-based navigation instead of a GraphQL client and a router.
- **API tests run against real PostgreSQL**, because the step update depends on its array functions.
- **No authentication**, as the requirements describe a single-user tool. Anyone with the link can edit the data.

## Deployment

| Part | Host | Settings |
| --- | --- | --- |
| Interface | Vercel | Root directory `frontend`, `VITE_API_URL` set to the live API URL |
| API | Render | Root directory `backend`, built from its Dockerfile, `DATABASE_URL` set to the database connection string |
| Database | Neon | PostgreSQL |

## Load testing

The load test runs on a local copy of the hosting plans, with its own live dashboard.

```bash
docker compose -f load-test/docker-compose.yaml up -d --build
```

Open http://localhost:8089. **Find the limit** adds users level by level until requests fail. **Set users live** lets you drag the number of users while the test runs. The API server size, the number of API servers and the database size can be changed too, even during a live test. Finished limit tests can be saved and compared, and are stored in `load-test/runs.json`.

The dashboard container can access Docker, because it resizes, starts and stops the containers under test. It is only reachable from the same computer.

Stop it and delete its data:

```bash
docker compose -f load-test/docker-compose.yaml down -v
```

### Setup

| Part | Limits | Copies |
| --- | --- | --- |
| API | 0.1 CPU, 512 MB RAM | [Render free web service](https://render.com/docs/free) |
| Database | 0.25 CPU, 1 GB RAM, 112 connections | [Neon at 0.25 CU](https://neon.com/docs/manage/computes), its smallest size |

- Neon does not publish the CPU share of 0.25 CU, so 0.25 CPU is an estimate. Neon can also scale up under load, which is not copied.
- Network distance, HTTPS and the free plan's sleep are not copied, so the live app will give different numbers.
- The database starts with 200 releases.
- Each user opens the list, opens a release and ticks a step, with one second between actions. One visit in ten also creates and deletes a release.
- The ramp starts with a one-minute warm-up that is not recorded, then adds 10 users every 20 seconds.
- **Slow** means the 95th percentile response time (p95) is over 1 second. **Broken** means more than 1% of requests fail. A request fails after 5 seconds without an answer.

### Before and after on the free size

The original code (`v1-baseline`) and the current code, which adds pagination and turns off per-request logging. All four copies ran at the same time on the same computer, each with 0.1 CPU for the API. Each level adds 25 users and lasts 12 seconds.

| | Original, copy 1 | Original, copy 2 | Current, copy 1 | Current, copy 2 |
| --- | --- | --- | --- | --- |
| Healthy up to | 50 users | 50 users | 100 users | 175 users |
| Broke at | 250 users | 250 users | 225 users | 300 users |
| Peak requests/s | 70 | 73 | 143 | 177 |
| p95 at 200 users | 2.5 s | 3.1 s | 1.1 s | 1.2 s |

- The current code answers about twice as many requests per second, and stays healthy for at least twice as many users.
- The breaking point did not clearly improve. The two copies of the current code broke on either side of the original.
- Results vary between sessions, so only runs from the same session should be compared.

### Scaling results

These runs include pagination and have per-request logging turned off. Each adds 400 users every 10 seconds, up to 4,000.

| API servers | Database | API cost per month | Healthy up to | Peak requests/s | What ran out first |
| --- | --- | --- | --- | --- | --- |
| 1 Standard (1 CPU) | 0.25 CU | $25 | 4,000 users | 3,542 | Database CPU, 100% |
| 3 Standard | 0.25 CU | $75 | 1,600 users | 1,362 | Database CPU, 100% |
| 3 Standard | 2 CU | $75 | 4,000 users | 4,248 | Nothing, API 31% and database 23% |

- No request failed in these runs, so 4,000 users is where the test stopped, not a breaking point.
- More API servers did not help while the database was full. Each server opens up to 10 connections, so three servers put more connections on the same small database.
- Each setup was tested once.
- Prices are from [Render](https://render.com/pricing) in December 2026. They do not include the database.

### Baseline results

| Run | Healthy up to | Slow at | Broke at | Peak requests/s |
| --- | --- | --- | --- | --- |
| 1 | 40 users | 50 users | 160 users | 38.3 |
| 2 | 30 users | 40 users | 160 users | 39.7 |

At 160 users, about 70% of requests failed. The API was using its full 0.1 CPU while the database used under 1% of a CPU, so the API's CPU is the bottleneck.

## Known limits

Nothing is cached. Each API server runs as a single process, so sizes above 1 CPU help less than adding servers, and uses up to 10 database connections.
