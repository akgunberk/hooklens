# ADR 0002 — Application architecture and data flow

- Status: Accepted
- Date: 2026-12-14

## Context

We need a visibly strong frontend and credible backend depth without over-scoping a
two-week build. The tool must run locally with one command and demonstrate real
backend concerns: signed ingest, persistence, queues, retries, realtime updates, and
session auth.

## Decision

- **Frontend:** Next.js App Router (latest stable) with React and TypeScript. App
  views are client-rendered behind auth using TanStack Query; the App Router provides
  routing, layouts, and the public auth page shell. Tailwind + Radix primitives in
  later phases.
- **API:** separate Hono service (`apps/api`) exposing `/api/v1` REST endpoints,
  `/ingest/:token`, `/api/v1/stream` (SSE), and the demo receiver. Browser talks to it
  directly using `NEXT_PUBLIC_API_URL` with credentialed CORS. Keeping a real API
  boundary (rather than Next server actions only) makes the full-stack work explicit.
- **Database:** Postgres 16 + Drizzle ORM. Business rules and ownership checks live
  in API service functions; tables use UUID primary keys, foreign keys, and targeted
  indexes (idempotency unique index, event ordering, delivery lookup).
- **Queue:** Redis 7 + BullMQ. A separate `apps/worker` process consumes delivery jobs
  with built-in attempts and exponential backoff. Setting delivery status and
  recording attempts happens inside the job so each attempt is observable.
- **Realtime:** one-way SSE from API to browser. API publishes via Redis pub/sub after
  ingest and worker publishes after each delivery transition, so events flow across
  processes. On reconnect, clients refetch state to fill gaps.
- **Demo receiver:** `POST /mock/destination?fail=N` returns `500` while the attempt
  header is `<= N`, then `200`. Deterministic, stateless, demo-only; documented so it
  is not mistaken for a product feature.
- **Local orchestration:** Docker Compose for Postgres + Redis now; web/api/worker
  services and one-command startup are added once Dockerfiles exist. No public
  hosting in v1; the demo is a recorded walkthrough.
- **Retries are at-least-once**, not exactly-once. Events and deliveries carry stable
  IDs so destinations can deduplicate. Enqueue-after-commit is accepted for v1 with
  the transactional outbox documented as the production upgrade.

## Alternatives considered

- **Single Next.js app with route handlers / server actions:** fewer moving parts,
  but hides the API boundary and queue worker, and gives weaker backend signal.
- **Polling instead of SSE:** simpler, but less impressive realtime UX and no pub/sub
  story. SSE is sufficient (server → client only) and simpler than WebSockets.
- **Postgres-backed queue or in-process worker:** avoids Redis, but BullMQ demonstrates
  practical queue/retry semantics and keeps worker isolated from API restarts.
- **WebSockets:** bidirectional overkill for one-way updates; more auth/heartbeat work.

## Consequences

- Three deployable processes plus two data stores: more setup, but each is small and
  local Compose hides it from reviewers.
- CORS/cookie configuration must be exact (`WEB_ORIGIN`, credentials, localhost URLs).
- SSE fan-out needs a shared Redis subscriber and user filtering; reconnect must be
  tested in E2E.
- Next.js server-side data fetching is deliberately limited; auth-gated screens are
  client components, which is appropriate for a realtime console.
