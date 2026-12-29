# AGENTS.md

Hooklens is a local-first webhook inspector and replay console. This file is the
operating manual for any AI agent (or human) working in this repository.

## Product in one paragraph

Developers create a webhook source, point services at its signed ingest URL, watch
events arrive live, inspect headers/JSON/delivery attempts, forward events to a
destination, and replay deliveries. A bundled demo receiver can fail deterministically
so retries and exponential backoff are visible. The frontend is the portfolio hero;
the backend is real and production-shaped.

## Current status

- **Phase 1 (foundation)** — complete: monorepo, strict TypeScript, lint/format,
  unit tests, builds, secret scanning, pre-commit hooks, CI, Docker infra, specs/ADRs.
- **Phase 2 (backend data + auth)** — complete: shared security primitives
  (`@hooklens/shared`), Drizzle schema + migrations (`@hooklens/db`), Postgres
  integration test harness wired into `pnpm verify` + CI, cookie-session auth API
  (`/api/v1/auth/login|logout|me`, Argon2id, hashed sessions, Origin/CORS/security
  headers), idempotent demo seed (demo user + Payments/GitHub sources with encrypted
  signing secrets), owner-scoped sources API (`/api/v1/sources` list/create/detail/update).
- **Phase 3 (in progress)** — signed webhook ingest core, Redis per-source rate
  limiting, BullMQ enqueue (jobId = deliveryId), delivery worker with signed
  forwarding, attempt rows, exponential backoff/retries, timeouts, and demo receiver
  `/mock/destination?fail=N` done. Replay + owner-scoped event read APIs
  (list/detail/overview, keyset cursor, filters) done. SSE live updates
  (`/api/v1/stream`, Redis pub/sub, heartbeat) done. Login brute-force protection
  (per IP + per email) done. Signed CLI sender done. Pending: test-event endpoint.
- **Phase 4+ (product)** — not implemented yet. Follow `docs/DELIVERY_PLAN.md`.

Postgres integration tests are wired (`pnpm db:test:reset && pnpm test:integration`,
included in `pnpm verify` and required CI). Playwright E2E/a11y (Phase 5) is **not
wired yet**; when added, it must also be added to `pnpm verify` and required CI.

## Repository map

```text
apps/web             Next.js App Router frontend (portfolio UI)
apps/api             Hono API: REST, signed ingest, SSE, demo receiver
apps/worker          BullMQ worker: forwarding, retries, attempt history
packages/shared      Zod contracts, signing, backoff, crypto helpers
packages/db          Drizzle schema, migrations, DB client, test helpers
docs/specs           PRD and architecture
docs/adr             Architecture Decision Records
docs/ai              Reviewer rubric and AI workflow docs
.github              CI, CodeQL, Dependabot, PR template
docker-compose.yml   Postgres 16 + Redis 7 (app services added later)
```

## Commands

```bash
pnpm install              # install workspace dependencies
pnpm verify               # format:check → lint → typecheck → unit → reset test DB → integration → build → secretlint
pnpm format               # write Prettier formatting
pnpm lint                 # root ESLint + Next.js ESLint
pnpm typecheck            # tsc --noEmit in every package
pnpm test                 # Vitest unit tests (no Docker needed)
pnpm db:test:reset        # drop/recreate hooklens_test + apply migrations (guard: name must end _test)
pnpm seed:demo            # idempotently seed demo@hooklens.local + Payments/GitHub sources (uses root .env)
pnpm test:integration     # real-Postgres integration tests; packages run sequentially (one shared _test DB)
pnpm build                # build every package/app
pnpm secretlint           # scan the repo for secrets
docker compose up -d postgres redis
docker compose down
```

Single package examples:

```bash
pnpm --filter @hooklens/api test
pnpm --filter @hooklens/api dev
pnpm --filter @hooklens/web dev
```

## Stack decisions (do not change without an approved ADR)

- Node 24 LTS in `.nvmrc`, CI, and Docker. pnpm 12 workspaces + Turborepo.
- TypeScript stays on **6.0.x** until `typescript-eslint` and `eslint-config-next`
  support TypeScript 7. (`~6.0.3` is pinned in the pnpm catalog.)
- Next.js App Router for `apps/web`; Hono for `apps/api`; BullMQ for `apps/worker`;
  Drizzle + Postgres; Redis for queues, rate limits, and pub/sub; Zod for boundaries.
- Backend packages use NodeNext ESM: relative imports need a `.js` extension in
  TypeScript source.
- No product AI feature in v1. AI is part of the development process, not the product.

## Conventions

- **TypeScript:** strict, no `any`, no `@ts-ignore`/`@ts-expect-error` without a
  written reason and reviewer approval. Prefer `type` imports.
- **Validation:** every external input (HTTP body/params/query, env vars, queue
  payloads, URL params) is parsed with Zod at the boundary. Do not trust `as` casts.
- **Errors:** API errors use a stable JSON envelope (defined in the PRD/specs).
  Never leak stack traces, secrets, or raw SQL errors to clients. Never log secrets,
  passwords, session tokens, signing secrets, or full sensitive payloads.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`, `test:`,
  `refactor:`), enforced by commitlint. Keep commits focused.
- **Git flow:** short-lived branches and PRs after the initial scaffold. Required
  checks must be green before merge. Do not commit directly to `main` once rulesets
  are enabled.
- **Docs:** behavior changes update the spec/ADR/README that describes them.

## Guardrail integrity (non-negotiable)

AI agents and humans must **never** make a gate pass by weakening it. Without explicit
human approval, do not:

- edit or disable `.github/workflows/*`, `lefthook.yml`, `turbo.json` gates, ESLint,
  Prettier, TypeScript strictness, Vitest config, coverage thresholds, or secretlint;
- add `.skip`, `.only`, `xit`, `it.todo`, `--passWithNoTests`, or delete/loosen tests
  or assertions to make a failure disappear;
- add `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, or `as any` to hide errors;
- add a runtime dependency without explaining why the existing stack cannot do it;
- approve new dependency install scripts (`allowBuilds` in `pnpm-workspace.yaml`)
  without reviewing what the script does;
- add entries to `minimumReleaseAgeExclude` without review, or lower
  `minimumReleaseAge` (supply-chain cooldown, 1440 minutes) to install a brand-new
  package;
- replace SHA-pinned GitHub Actions with mutable tags;
- bypass hooks (`--no-verify`), force-push shared branches, or commit secrets.

If a gate blocks progress, stop and explain: what failed, the root cause, and the
smallest legitimate fix. Ask before changing any guardrail.

## AI-first workflow (per vertical slice)

1. Read the relevant section of `docs/specs/PRD.md`, `docs/ARCHITECTURE.md`, ADRs, and
   the current milestone in `docs/DELIVERY_PLAN.md`.
2. Write a short change plan: files to touch, behavior, test cases, risks. Do not code
   until the plan matches the acceptance criteria.
3. Write a failing test/reproduction first for logic and API behavior.
4. Implement the smallest complete change for that slice. No unrelated refactors.
5. Run the relevant checks, then `pnpm verify` before claiming completion. Report the
   exact commands and results. Never say "tests pass" without running them.
6. Launch the `reviewer` subagent (read-only) on the diff. Fix blocking findings.
7. The human reviews the diff, runs/checks the demo, and merges. Agents do not approve
   their own work.
8. Update the milestone checklist and docs.

## Security rules

- Secrets live in `.env` (gitignored) or CI secrets. `.env.example` may contain only
  local demo placeholders. Never print secret values in logs, errors, or tests.
- Signing secrets are encrypted at rest (AES-256-GCM) and only returned to the
  authenticated owner. Session tokens are random, stored hashed, and sent in
  httpOnly cookies.
- Every management query is scoped by the authenticated `user_id` (IDOR defense).
- Webhook ingest is verified with HMAC-SHA256 over `timestamp.rawBody`, using a
  timing-safe comparison and timestamp skew window before parsing JSON.
- Treat all webhook payloads, headers, and destination responses as untrusted data.
  Render JSON as text, never as raw HTML (`dangerouslySetInnerHTML` is forbidden).
- Destination URLs are http/https only; document SSRF limits for local demo mode.
- Login must have Redis-backed brute-force protection (per-IP + per-email rate limit,
  generic `429`) before Phase 3 is considered done; never log credentials or tokens.
- Ingest rate limiting must be layered by Phase 4: pre-lookup per-IP/global limiter
  plus per-source token bucket with burst/refill (the `60/60s` fixed window is a demo
  default only); document Redis failure policy and monitor 429s/queue lag. Current
  ingest policy: fail closed with fast Redis timeouts (500, no infinite retry hang).
- Run `pnpm secretlint` and keep dependencies patched; no high/critical audit
  vulnerabilities may ship without a documented, approved exception.

## Definition of done for a slice

- [ ] Acceptance criteria in the spec are met; no out-of-scope changes.
- [ ] Tests cover happy path, failure path, and authorization/validation edges.
- [ ] `pnpm verify` is green locally and in CI.
- [ ] Integration tests updated (Phase 2+) and Playwright + axe updated for UI
      changes (Phase 5+), with no new critical/serious accessibility violations.
- [ ] Reviewer subagent has reviewed the diff; blocking findings resolved.
- [ ] Docs/spec/ADR updated; no secrets, debug logs, or dead code left behind.
- [ ] Demo still works (or the PR explains what changed in the demo).

## Reviewer agent

Use the `reviewer` subagent with `docs/ai/REVIEW_CHECKLIST.md`. It is read-only and
reports findings in severity order with file and line references. The agent that
wrote the code must not be the only reviewer.
