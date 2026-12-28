# ADR 0003 — Security model

- Status: Accepted (target controls implemented across Phases 2–4)
- Date: 2026-12-14

## Context

Hooklens accepts unauthenticated traffic from the internet (signed webhooks), stores
potentially sensitive payloads, makes outbound HTTP requests to user-provided URLs,
and authenticates a browser session. It is a small app, but every OWASP Top 10 category
has a realistic attack surface. Controls must be explicit, testable, and simple enough
to implement and explain.

## Decision

### Authentication and sessions

- Seeded demo user only in v1; passwords hashed with **Argon2id**.
- Login issues a random 256-bit session token in an `HttpOnly`, `SameSite=Lax`
  cookie; `Secure` is enabled outside local development. Only a SHA-256 hash of the
  token is stored in `sessions`, with expiry and revocation on logout.
- Authentication is a reusable middleware that loads the session and user; missing or
  expired sessions return `401` without detail.

### Authorization

- Every management query (sources, events, deliveries, replay, SSE) is scoped by the
  authenticated `user_id`, not just by resource ID. IDOR is covered by integration
  tests (when a second user fixture exists).
- Ingest is authorized by knowledge of the unguessable ingest token **and** a valid
  HMAC signature; neither alone is sufficient to create trusted events.

### CSRF, CORS, and browser boundaries

- Cookie-authenticated state-changing requests must carry an `Origin` matching
  `WEB_ORIGIN`; the API enforces this independently of CORS.
- CORS allows exactly `WEB_ORIGIN`, with credentials, and only required methods and
  headers. No wildcard origins.
- Security headers on API responses (nosniff, frame deny, referrer policy) and
  Next.js defaults; no `X-Powered-By`.

### Ingest integrity (cryptography)

- Signature header format: `X-Hooklens-Signature: t=<unix-seconds>,v1=<hex>`.
- `v1 = HMAC-SHA256(signingSecret, "<t>.<rawBody>")`. Verify over the exact raw bytes
  before JSON parsing. Compare with `crypto.timingSafeEqual`.
- Reject timestamps outside a 5-minute window (replay mitigation); message age is
  shown as a verification detail.
- Signing secrets are random 256-bit values, encrypted at rest with AES-256-GCM
  (random IV, auth tag) using `SECRETS_ENCRYPTION_KEY`; only the authenticated owner
  can read them through the API. Secrets are never logged or returned in list views.
- Secrets in logs/errors/tests are prohibited; `.env` is gitignored and `.env.example`
  holds only local demo placeholders.

### Input handling and DoS limits

- Zod validates env at boot and every HTTP/queue boundary (body, params, query).
- Login brute-force protection: two independent Redis counters, per IP (default 50) and
  per email (default 10) per 15 minutes, both configurable. An attempt is reserved
  atomically before password hashing; success clears the email counter and returns the
  IP slot. Excess attempts get a generic `429` + `Retry-After`, whether or not the email
  exists. It **fails closed**: if Redis is unavailable, nobody can log in. If only the
  cleanup after a correct password fails, login succeeds and the failure is logged.
  Known limits:
  - Anyone who knows an email can lock it out, and can repeat this every window.
    Planned mitigation: device cookies (see `docs/DELIVERY_PLAN.md`, Phase 4).
  - Windows are aligned to the clock, so up to twice the limit is possible across a
    boundary, and a window started late is shorter than 15 minutes.
  - The IP is the socket address. Behind a proxy or load balancer all clients share it;
    trusting `X-Forwarded-For` needs a configured, trusted proxy first.
  - Fixed window only; the increasing backoff mentioned in the PRD is not implemented.
  - IPv6 clients are counted per full address, so one `/64` can rotate past the IP limit.
    The per-email limit still applies.
  - An attempt refused by the email limit, or one that fails on a server error, still
    uses up its slot.
  - A refund is not tied to the window that reserved it, so a login that spans a boundary
    can give the new window one extra attempt.
- Raw ingest body is size-limited (default 256 KiB). Demo default rate limit is a
  fixed window `60 req / 60s` per source via Redis after signature verification,
  writing `429` + `Retry-After`. Phase 4 hardening adds a pre-lookup per-IP/global
  limiter, a per-source token bucket with configurable burst/refill, per-user source
  quotas, an explicit Redis-failure policy, metrics, and load-tested defaults.
- Postgres access uses Drizzle parameterized queries (no string-built SQL).
- JSON payloads are stored as data and rendered as text/tree components; raw HTML
  injection is forbidden (`dangerouslySetInnerHTML` not allowed).
- Error envelope is stable and generic; no stack traces, SQL errors, or secret values
  in responses or logs.

### Outbound requests (SSRF)

- Destination URLs must be `http`/`https` URLs. Requests time out; response bodies
  are truncated before storing as snippets.
- Local/private destinations are intentionally allowed in local demo mode (the demo
  receiver lives on localhost). Production hardening would resolve DNS and deny
  private/link-local ranges and re-check redirects; this is documented as a known
  limitation rather than silently ignored.

### Dependencies, secrets, and supply chain

- secretlint on staged files locally; gitleaks, `pnpm audit` (high+), CodeQL, and
  Dependabot in GitHub. Lockfile committed; CI installs with `--frozen-lockfile`.
- New runtime dependencies need a written justification; prefer Node/Web APIs and
  existing libraries.
- AI agent guardrails: agents cannot weaken CI/tests/lint, cannot commit secrets, and
  must request approval for auth/schema/security changes.

## Consequences

- A few extra tables/helpers (sessions, AES-GCM wrapper, rate limiter) compared with a
  toy demo, but each is small and testable.
- Local HTTP requires `Secure` cookie flag off and explicit `WEB_ORIGIN=http://localhost:3000`.
- Without outbound SSRF filtering, arbitrary destination URLs are a documented
  production risk; reviewers see that trade-off explicitly.
- Security behavior is covered by unit tests (signature, crypto), integration tests
  (401/400/413/429, Origin checks, idempotency, IDOR), and E2E (login/logout, XSS-safe
  payload rendering).
