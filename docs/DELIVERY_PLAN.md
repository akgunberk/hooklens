# Delivery Plan

Target: 10 working days (~60–65 focused hours), demoable by Day 8, packaged by Day 10.
Scope is frozen: cut from **Stretch only**, never from the core flow or guardrails.

## Status overview

| Day | Focus                                         | Status      |
| --- | --------------------------------------------- | ----------- |
| 1   | Foundation and guardrails                     | Complete    |
| 2   | Backend data + auth                           | Complete    |
| 3   | Ingest + delivery + SSE                       | In progress |
| 4   | Backend hardening + checkpoint                | Not started |
| 5   | Frontend foundation                           | Not started |
| 6   | Inbox read path + visual checkpoint           | Not started |
| 7   | Replay + live delivery                        | Not started |
| 8   | Full-flow polish + demo checkpoint            | Not started |
| 9   | Hardening, E2E, a11y, reviewer audit          | Not started |
| 10  | README, demo video, release, career packaging | Not started |

## Phase 1 — Foundation (Day 1) — Complete

- [x] Git repo on `main`, MIT license, `.gitignore`, `.env.example`, `.nvmrc` (Node 24)
- [x] pnpm workspaces + pnpm catalog + Turborepo (`apps/web`, `apps/api`,
      `apps/worker`, `packages/shared`)
- [x] Strict TypeScript 6.0.x everywhere, NodeNext for services/shared, bundler
      resolution for Next.js
- [x] ESLint flat config (type-aware strict TS for services/shared, Next.js config
      for web) + Prettier + `eslint-config-prettier`
- [x] Vitest unit tests in shared/api/worker, builds for every package
- [x] Zod env validation at API/worker entry points
- [x] Docker Compose: Postgres 16 + Redis 7 with healthchecks, published on
      `127.0.0.1` only (no LAN exposure)
- [x] Supply-chain guardrails: pnpm 24h release-age cooldown, `allowBuilds` allowlist,
      Dependabot major-version ignores for toolchain-blocked bumps, GitHub Actions
      pinned to full commit SHAs
- [x] secretlint + lefthook pre-commit (format, secretlint, lint, typecheck) and
      commitlint commit-msg hook
- [x] GitHub Actions CI (quality gates + security checks) and CodeQL workflow;
      Dependabot config; PR template
- [x] `AGENTS.md`, PRD, architecture, ADR-0001/0002/0003, reviewer checklist and
      read-only OpenCode reviewer agent
- [x] `opencode.jsonc` project config
- [x] Public GitHub repo `akgunberk/hooklens`, first CI run green, ruleset on `main`
      requiring PR + status checks (non-fast-forward, deletion protection)

## Phase 2 — Backend data + auth (Day 2)

- [x] Drizzle schema/migrations for users, sessions, sources, events, deliveries,
      delivery_attempts (`@hooklens/db`, UUID PKs, indexes, migration applied)
- [x] Seed script framework + demo seed data (demo user, two sources; idempotent,
      encrypted signing secrets, `pnpm seed:demo`, integration tests)
- [x] Shared crypto/utils: HMAC sign/verify, AES-256-GCM secret encryption, backoff
      schedule; unit tests
- [x] Auth: Argon2id login, hashed session tokens, httpOnly cookie, logout, me;
      Origin checks, CORS; integration tests
- [x] Sources API: list/create/detail/update with owner scoping, ingest token + secret
      handling, Zod contracts; integration tests (`/api/v1/sources`)
- [x] Integration test harness against real Postgres (dedicated `_test` DB reset +
      migrations + schema tests), wired into `pnpm verify` and CI; Redis client joins
      in Phase 3 when first used

## Phase 3 — Ingest + delivery + SSE (Day 3)

- [x] Raw-body ingest endpoint with HMAC + timestamp verification, size limit, rate
      limiting, idempotency, BullMQ enqueue after commit (jobId = deliveryId);
      integration tests for 202/200/400/401/413/429 and queued jobs
- [x] BullMQ queue + worker: signing, forwarding, timeouts, attempt records,
      exponential backoff, final failure; worker integration tests
- [x] Replay endpoint + new delivery cycle; integration tests
- [x] Overview/list/detail APIs with cursor pagination + filters; integration tests
- [x] Redis pub/sub publisher + SSE endpoint with session filtering, heartbeat, clean
      disconnect
- [x] Demo receiver `/mock/destination?fail=N` (attempt-based 500/200, capped fail)
- [ ] Test-event endpoint
- [x] Signed CLI sender (`pnpm --filter @hooklens/api cli:send`)
- [x] Login brute-force protection: Redis-backed rate limiting per IP + per email
      (fixed window; no backoff yet, see ADR 0003), generic `429` without account enumeration, integration tests

## Phase 4 — Backend hardening (Day 4)

- [ ] Ingest abuse hardening: pre-lookup per-IP/global limiter (random-token floods),
      per-source token bucket with burst + refill configurable per source/plan,
      per-user source quota; demo fixed-window `60/60s` documented as placeholder only
- [ ] Rate-limit failure policy + observability: revisit current fail-closed policy
      (fast Redis timeouts → 500), add metrics for 429s / Redis latency / queue lag,
      load-test and tune limits
- [ ] Rate-limit/idempotency/auth edge tests, error envelope polish, request IDs
- [ ] CLI end-to-end smoke: send signed event → inspect delivery attempts/retries
- [ ] Backend docs update, ADR updates for any deviations
- [ ] **Checkpoint 1:** show test output + terminal demo of ingest → retries → replay
- [ ] Device cookie for login: a browser that has logged in before gets a signed cookie
      with its own attempt counter, so strangers cannot lock it out
- Deferred: increasing login backoff (it would worsen lockout until device cookies exist)

## Phase 5 — Frontend foundation (Day 5)

- [ ] Tailwind + design tokens + typography + Radix primitives; app shell
- [ ] Typed API client + TanStack Query setup (credentials, error envelope handling)
- [ ] Login page, auth guard/redirect, logout; overview dashboard; source pages;
      send-test-event modal; loading/empty/error states
- [ ] Playwright scaffold + CI e2e job wired

## Phase 6 — Inbox read path (Day 6)

- [ ] SSE hook (withCredentials, reconnect, refetch-on-reopen, cleanup) + live indicator
- [ ] Live event list with filters, cursor "Load more", master–detail layout
- [ ] Event detail: JSON tree + raw toggle/copy, headers, signature badge, metadata
- [ ] Responsive/mobile layout, keyboard basics, axe smoke on key pages
- [ ] **Checkpoint 2:** screenshots of login, overview, inbox for visual feedback

## Phase 7 — Replay + live delivery (Day 7)

- [ ] Delivery timeline with attempts, status transitions, next retry timing
- [ ] Replay action with pending state and live updates; past deliveries visible
- [ ] Simulator templates + JSON validation; demo receiver failure affordance
- [ ] Mobile detail experience, motion with reduced-motion, empty/error polish

## Phase 8 — Full-flow polish (Day 8)

- [ ] Playwright E2E happy path: login → send event → live inbox → inspect → replay
      with fail-twice demo → delivered; axe on main screens
- [ ] Responsive QA at 375/768/1440, copy polish, remaining UI bugs
- [ ] **Checkpoint 3:** you run the full demo locally and give feedback

## Phase 9 — Hardening & QA (Day 9)

- [ ] E2E edge cases: filters, source creation, logout/redirect, mobile detail,
      duplicate/idempotent behavior (API), session expiry basics
- [ ] Keyboard/focus audit, reduced-motion check, manual error-state checks
- [ ] Reviewer-agent audit of full diff/branch; fix blockers/majors
- [ ] `pnpm verify:all` green locally and in CI; known issues documented

## Phase 10 — Ship & package (Day 10)

- [ ] README above the fold: pitch, video/GIF, badges, skills table, quickstart
- [ ] Screenshots, architecture diagram, AI-first/guardrails section, trade-offs,
      limitations & next steps
- [ ] Seed/reset, one-command `docker compose up --build` verified from clean clone
- [ ] 2–3 minute demo video + GIF using `docs/DEMO_SCRIPT.md`
- [ ] Repo description/topics, pinned repo, tag `v1.0.0`, resume bullets + interview notes

## Stretch (only if ahead — never before Day 9 is green)

Command palette/shortcuts, search, activity chart, export JSON, multiple destinations,
secret rotation, GitHub OAuth, OpenAPI + generated client, hosted deployment, theme toggle.

## Working agreements

- Each phase ends with a plain-language walkthrough + "what to learn" notes for the
  repo owner before moving on.
- Tests first for logic/API; no gate weakening; reviewer agent before merge.
- Agents may implement on a feature branch and run checks; the human reviews and
  confirms before merge where practical.
