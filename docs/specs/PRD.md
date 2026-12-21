# Hooklens — Product Requirements (MVP)

## 1. Problem

Debugging webhooks is painful: payloads are opaque, delivery failures are invisible,
and replaying a failed event usually means re-triggering the provider or writing a
throwaway script. Hooklens gives developers a local-first console to **see, inspect,
forward, retry, and replay** webhooks.

## 2. Target user

A developer integrating third-party webhooks (payments, source control, messaging)
who needs to answer quickly:

- Did the webhook arrive? What exactly was sent?
- Was the signature valid? Was it a duplicate?
- Did my endpoint accept it? If not, what did it return, and did retries happen?
- Can I replay it now without asking the provider to resend?

## 3. MVP user journey (demo script)

1. Sign in with the seeded demo account.
2. Open a source (for example "Payments") and copy its ingest URL and signing secret.
3. Send a signed event via the CLI/curl **or** the UI simulator.
4. The event appears in the live inbox without a page refresh.
5. Open the event: headers, JSON body, signature status, and delivery timeline.
6. The demo destination returns HTTP 500 for the first two attempts, so the timeline
   shows retry attempts with increasing delays, then `Delivered`.
7. Click **Replay**: a new delivery starts, fails twice, and succeeds again.
8. Filter events by source and delivery status; create a new source from the UI.
9. Reload the page: everything is persisted in Postgres.

## 4. Functional requirements

### 4.1 Authentication (seeded demo account)

- `POST /api/v1/auth/login` verifies email + password (Argon2id) and sets an httpOnly,
  SameSite=Lax session cookie. Sessions are stored hashed in Postgres with expiry.
- `GET /api/v1/auth/me` returns the current user; `POST /api/v1/auth/logout` revokes
  the session and clears the cookie.
- Only the seeded demo account exists in v1; public signup is out of scope.
- State-changing cookie-authenticated requests verify the `Origin` header.
- **Brute-force protection (Phase 3, after Redis):** login attempts are rate limited
  per IP + per email with a Redis-backed window/backoff; excess attempts return a
  generic `429` without revealing whether the email exists. Generic failures and
  timing-equalized verification stay in place.

### 4.2 Sources

- A user can list, create, view, and update sources. Each source has: name, ingest
  token (unguessable), signing secret (encrypted at rest), destination URL, timestamps.
- Source detail returns a ready-to-copy ingest URL and a curl/CLI sender command.
- Destination URLs accept only `http`/`https`. Local destinations are allowed in demo
  mode (documented SSRF limitation).
- Deleting and secret rotation are post-MVP.

### 4.3 Webhook ingest

- `POST /ingest/:ingestToken` accepts a JSON body with:
  - `X-Hooklens-Signature: t=<unix-seconds>,v1=<hex hmac-sha256(secret, "<t>.<rawBody>")>`
  - optional `X-Hooklens-Event: <event-type>`
  - optional `Idempotency-Key: <key>`
- Checks, in order: body size limit, source lookup by ingest token, secret
  decryption + signature/timestamp verification (5-minute window, constant-time
  HMAC), per-source rate limit, JSON parsing, idempotency, then persistence.
  Signature/token failures share one generic `401`; signed requests over the limit
  return `429` with `Retry-After`.
- Valid new event: store event + pending delivery, enqueue a BullMQ job, publish a
  realtime event, return `202 { eventId, deliveryId }`.
- Duplicate `(source, idempotency key)`: return `200 { eventId, duplicate: true }`
  and do **not** enqueue another delivery.
- Invalid/expired signature → `401`; oversize → `413`; rate limited → `429` with
  `Retry-After`; malformed JSON → `400`. Errors never reveal whether a token exists.
- **Rate-limit hardening (Phase 4):** the `60 req / 60s` per-source fixed window is a
  configurable demo default, not production sizing. Harden with a pre-lookup per-IP +
  global limiter (covers random-token floods), a per-source token bucket with
  burst + refill configurable per source/plan, per-user source quotas, an explicit
  fail-open/fail-closed Redis policy, and load-tested limits with metrics for 429s,
  Redis latency, and queue lag. Current policy: ingest fails **closed** — fast Redis
  client timeouts → 500, quota never silently skipped.

### 4.4 Delivery worker, retries, and replay

- Worker consumes jobs from `deliveries` queue and POSTs the event JSON to the source's
  destination URL with headers: event ID, delivery ID, attempt number, signature.
- Attempts are recorded (`delivery_attempts`): number, status code, error, duration,
  response snippet, timestamps.
- `2xx` → `delivered`. Non-`2xx`, network error, or timeout → retry with exponential
  backoff up to `DELIVERY_MAX_ATTEMPTS` (default 4), then `failed`.
- Backoff base delay and max attempts are env-configurable so E2E tests run fast.
- Replay (`POST /api/v1/events/:id/replay`) creates a new delivery with a new attempt
  cycle and enqueues it. Original deliveries remain visible.
- Delivery is at-least-once. Event header lets destinations deduplicate.

### 4.5 Realtime updates

- `GET /api/v1/stream` is an authenticated SSE stream.
- Events are published through Redis pub/sub so the separate worker and API processes
  share updates; the API filters messages to the session user's sources.
- Stream emits `event.created`, `delivery.updated`, and heartbeat comments. The client
  reconnects automatically and refetches the list after a reconnect to fill gaps.

### 4.6 Frontend screens (Next.js App Router)

- `/login` — email/password form, demo credentials shown in demo mode, inline errors.
- `/` — overview: counts (`received`, `delivered`, `retrying`, `failed`), recent
  events, quick actions.
- `/inbox` — live list + detail panel; source/status filters; cursor "Load more";
  deep-linkable selected event; live status pills; replay action.
- `/sources` — source cards and create dialog.
- `/sources/[id]` — ingest URL, secret reveal/copy, destination editing, curl/CLI
  snippet, recent events.
- All screens: loading skeletons, empty states, error states with retry, responsive
  layout, keyboard operable controls, visible focus, AA contrast.

### 4.7 Demo receiver (not product API)

- `POST /mock/destination?fail=N` returns `500` while `X-Hooklens-Attempt <= N`,
  otherwise `200 { "received": true }`. Clearly documented as a demo helper.

## 5. Non-functional requirements

- **Security:** OWASP-aligned controls (see ADR 0003). No secrets in repo/logs. All
  inputs validated. Owner-scoped data access. Security headers and CORS allowlist.
- **Accessibility:** WCAG 2.2 AA intent; zero critical/serious axe violations on key
  pages; full keyboard operation for dialogs, filters, and replay; reduced-motion
  support.
- **Responsive:** usable at 375px, 768px, and 1440px widths.
- **Performance:** inbox updates render quickly; list uses cursor pagination, not
  unbounded queries. No known N+1 queries on main screens.
- **Reliability:** deterministic retry demo; worker/API recover after restart; tests
  cover failure paths. Transactional outbox and exactly-once are documented as
  post-MVP.
- **Local-first:** `docker compose up --build` runs the whole product; seed/reset
  scripts produce a populated demo workspace.

## 6. Out of scope (v1)

Public signup, OAuth, teams/RBAC, billing, public internet deployment, custom
transformation code, alerting, secret rotation, mobile apps, AI features in the
product, exactly-once delivery, and visual regression as a required CI gate.

## 7. Success criteria

- A reviewer can clone the repo, start the stack with one command, log in, and run
  the full demo journey without reading source code.
- Every MVP requirement above has at least one automated test or an explicit
  verification note in the PR.
- CI is green on `main`; rulesets block merges with failing required checks.
- README + 2–3 minute video explain the product, architecture, AI-first workflow,
  guardrails, and trade-offs clearly enough to support an interview conversation.
