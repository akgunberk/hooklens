# Architecture

Status: **Phase 1 scaffold complete.** Target architecture is defined; product
components are implemented in Phases 2–8. See ADRs in `docs/adr/`.

## 1. Context

Hooklens is a local-first webhook debugging console. A browser UI talks to an HTTP API.
External services (or the UI simulator/CLI) send signed webhooks into the API. A
separate worker forwards accepted events to user-configured destinations and retries
failures. Realtime updates reach the browser over SSE.

```text
┌──────────────────┐        HTTPS/JSON, cookies, SSE        ┌──────────────────┐
│  apps/web        │ ─────────────────────────────────────▶ │  apps/api        │
│  Next.js (3000)  │ ◀───────────────────────────────────── │  Hono (4000)     │
└──────────────────┘        event.created / delivery.updated└────────┬─────────┘
                                                                      │
             signed webhook POST /ingest/:token                       │
        ┌──────────────────┐                                          │
        │ external service │ ────────────────────────────────────────▶│
        │ CLI / simulator  │                                          │
        └──────────────────┘                                          │
                                                                      │
                        ┌─────────────────────────────────────────────┼──────────────┐
                        │                                             │              │
                        ▼                                             ▼              ▼
                 ┌─────────────┐                               ┌────────────┐  ┌───────────┐
                 │  Postgres   │                               │   Redis    │  │  Worker   │
                 │  (state)    │                               │ queue +    │  │  BullMQ   │
                 └─────────────┘                               │ pub/sub +  │  │  (jobs)   │
                                                               │ rate limit │  └─────┬─────┘
                                                               └────────────┘        │
                                                                                     │ POST
                                                                                     ▼
                                                                          destination URL
                                                                     (demo receiver: /mock/destination)
```

## 2. Components

| Component         | Responsibility                                                                    | Phase |
| ----------------- | --------------------------------------------------------------------------------- | ----- |
| `apps/web`        | Next.js App Router UI: auth, overview, live inbox, detail, sources, design system | 5–8   |
| `apps/api`        | Hono REST API (`/api/v1`), signed ingest (`/ingest`), SSE, auth, demo receiver    | 2–4   |
| `apps/worker`     | BullMQ consumer: forward deliveries, record attempts, retry with backoff          | 3     |
| `packages/shared` | Zod API contracts, webhook sign/verify, backoff, AES-GCM helpers                  | 2+    |
| Postgres 16       | Users, sessions, sources, events, deliveries, delivery_attempts                   | 2     |
| Redis 7           | BullMQ queue, ingest rate limiting, SSE pub/sub fan-out                           | 2–3   |

## 3. Data model (target)

- `users` — id, email (unique), name, password_hash, created_at
- `sessions` — id, user_id, token_hash (unique), expires_at, created_at
- `sources` — id, user_id, name, ingest_token (unique), signing_secret_ciphertext,
  destination_url, created_at, updated_at
- `events` — id, source_id, event_type, idempotency_key (nullable), headers (jsonb),
  payload (jsonb), raw_body (text), size_bytes, received_at
  - unique `(source_id, idempotency_key)` where key is not null
- `deliveries` — id, event_id, destination_url, status
  (`pending|delivering|retrying|delivered|failed`), attempt_count, max_attempts,
  next_attempt_at, last_error, replay_of_delivery_id, created_at, updated_at
- `delivery_attempts` — id, delivery_id, attempt_number, status_code, error,
  duration_ms, response_snippet, requested_at, completed_at

All management queries filter by the session user's `user_id`. Indexes support event
list ordering (`received_at desc`), latest-delivery lookup, and attempt history.

## 4. Key flows

### 4.1 Ingest

1. API receives `POST /ingest/:ingestToken` and reads the raw body under a size limit.
2. Look up source by token. Verify HMAC signature over `timestamp.rawBody` with
   timestamp skew ≤ 5 minutes (timing-safe comparison). Fail with generic `401`.
3. Apply Redis rate limit per source/token; fail `429` with `Retry-After`.
4. Parse metadata; parse JSON. Insert event + pending delivery in one transaction,
   enforcing the idempotency unique index. A duplicate returns the existing event.
5. Enqueue a BullMQ job (job id = delivery id). On enqueue failure, mark/log for
   retry; the transactional outbox is a documented production improvement.
6. Publish `event.created` to Redis pub/sub and return `202`.

### 4.2 Forward + retry

1. Worker consumes a job with `attempts: DELIVERY_MAX_ATTEMPTS` and exponential
   backoff (`DELIVERY_BACKOFF_MS`).
2. Before the HTTP call, set delivery `delivering`, increment attempt count, create an
   attempt row, and publish `delivery.updated`.
3. POST JSON to destination with timeout, signing headers, event/delivery IDs, and
   attempt number.
4. On `2xx`: attempt + delivery `delivered`, publish update.
5. On error/non-`2xx`: record attempt failure. If attempts remain, BullMQ schedules
   a retry and delivery becomes `retrying` (with `next_attempt_at`). Otherwise
   `failed`. Publish update after each transition.
6. Manual replay creates a new delivery (new ID, same event/destination) and job.

Delivery is **at-least-once**. The destination receives `X-Hooklens-Event-Id` and
`X-Hooklens-Delivery-Id` to deduplicate; documented in README.

### 4.3 Realtime

- API has one Redis subscriber connection that publishes messages into an in-process
  fan-out; each SSE connection filters by the authenticated user's source IDs.
- Worker publishes through Redis; ingest publishes through the same publisher.
- Clients use `EventSource` with credentials. On reconnect, the client refetches the
  current list/detail to heal missed messages. Heartbeat comments (every
  `SSE_HEARTBEAT_MS`, default 30s) keep connections alive through proxies.
- Publishing is best-effort and happens after the database write. A failed publish is
  logged and never fails ingest or a delivery; Postgres stays the source of truth.
- The session is re-checked on every heartbeat, so a stream closes within one
  interval of logout or session expiry.
- Known limits:
  - A slow client is not dropped and there is no per-user connection cap.
  - Source IDs are loaded once per connection, so a source created later appears only
    after the client reconnects. This avoids a database query per message.
  - If the API's Redis subscription drops and recovers while a browser stays connected,
    messages published in between are lost and no refetch is triggered.
  - Replay does not publish on creation; the first update arrives when the worker
    starts the new delivery.

## 5. API surface

```text
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
GET    /api/v1/auth/me
GET    /api/v1/overview
GET    /api/v1/sources
POST   /api/v1/sources
GET    /api/v1/sources/:id
PATCH  /api/v1/sources/:id
POST   /api/v1/sources/:id/test-events
GET    /api/v1/events?sourceId=&status=&cursor=&limit=
GET    /api/v1/events/:id
POST   /api/v1/events/:id/replay
GET    /api/v1/stream
POST   /ingest/:ingestToken
POST   /mock/destination?fail=N        (demo helper, not product API)
GET    /healthz
```

## 6. Security architecture (summary — see ADR 0003)

- Passwords: Argon2id. Sessions: random 256-bit token, SHA-256 hash stored, httpOnly
  SameSite=Lax cookie (Secure in production), expiry, revocation on logout.
- CSRF: Origin allowlist check on all cookie-authenticated mutations + SameSite cookie.
- CORS: explicit allowlist (`WEB_ORIGIN`) with credentials; no wildcard.
- Ingest integrity: HMAC-SHA256 + timestamp window + timing-safe compare.
- Secrets at rest: signing secrets encrypted with AES-256-GCM using an env key.
- Validation: Zod at every boundary; request size limits; env validation at boot.
- Authorization: every source/event/delivery query scoped by `user_id`; IDOR tests.
- Output: API errors use a stable envelope without internals; UI renders payloads as
  text, never raw HTML.
- Dependency and secret scanning: secretlint locally, gitleaks + audit + CodeQL in CI.

## 7. Local runtime and deployment

- Local development: `docker compose up -d postgres redis`, apps run with pnpm.
- Demo: Docker Compose stack (web, api, worker, postgres, redis) with seed data;
  target `docker compose up --build` (added after app Dockerfiles exist).
- No public deployment in v1; a recorded walkthrough is the demo artifact.
- Browser calls API directly via `NEXT_PUBLIC_API_URL` (e.g. `http://localhost:4000`)
  with credentialed requests; `WEB_ORIGIN` controls CORS and Origin checks.

## 8. Deliberate trade-offs / post-MVP

- Transactional outbox and idempotent consumers around enqueue (currently documented
  gap; enqueue failure is surfaced/logged).
- SSRF-grade outbound filtering for arbitrary destinations (local demo destinations
  are intentionally private; non-demo hardening would resolve/deny private ranges).
- Secret rotation, multi-destination fan-out, retention jobs, search, teams/RBAC.
- Deployment hardening (TLS, secrets manager, backups, observability).
