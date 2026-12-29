# Hooklens

**See every webhook. Replay any delivery.**

[![CI](https://github.com/akgunberk/hooklens/actions/workflows/ci.yml/badge.svg)](https://github.com/akgunberk/hooklens/actions/workflows/ci.yml)
[![CodeQL](https://github.com/akgunberk/hooklens/actions/workflows/codeql.yml/badge.svg)](https://github.com/akgunberk/hooklens/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Hooklens is a **local-first webhook inspector and replay console** for developers. It
is also a portfolio project built spec-first with AI agents and hard automated
guardrails. See the roadmap and public checklist in [`docs/DELIVERY_PLAN.md`](docs/DELIVERY_PLAN.md).

> **Status: Phase 3 in progress.** Backend has Postgres schema/migrations,
> cookie-session auth, demo seed, owner-scoped sources API, signed webhook ingest
> with Redis rate limiting, BullMQ delivery worker with retries/backoff, and a demo
> receiver, replay/event APIs, SSE live updates, and login brute-force protection.
> A signed CLI sender is included. Pending: test-event endpoint, product UI, and recorded demo.

## What it will do

- Create a webhook **source** with an unguessable ingest URL and HMAC signing secret.
- Send signed events via `curl`, the CLI sender, or the built-in simulator.
- Watch events arrive **live** over SSE and inspect headers, JSON, and signature checks.
- Forward events to a destination with **retries, exponential backoff, and attempt history**.
- **Replay** any event and watch a bundled demo receiver fail twice before succeeding.
- Browse, filter, and deep-link events in a fast, accessible, responsive interface.

## Stack

| Layer    | Choice                                                                         |
| -------- | ------------------------------------------------------------------------------ |
| Frontend | Next.js App Router, React, TypeScript, Tailwind + Radix (Phase 5)              |
| API      | Hono, Zod, Node.js 24, Drizzle + Postgres 16                                   |
| Worker   | BullMQ + Redis 7, SSE via API + Redis pub/sub                                  |
| Shared   | Zod contracts, HMAC signing, AES-GCM secrets, backoff helpers                  |
| Quality  | ESLint 9, Prettier, TypeScript strict, Vitest, Playwright (Phase 5+), lefthook |
| Security | secretlint, gitleaks, `pnpm audit`, CodeQL, Dependabot                         |
| CI/CD    | GitHub Actions, required checks + ruleset on `main`                            |

## Quickstart (development)

Requirements: Node.js 24+ (`.nvmrc`), pnpm 12 (`packageManager`), Docker + Compose.

```bash
pnpm install
cp .env.example .env
docker compose up -d postgres redis
pnpm verify   # includes resetting the local *_test DB and running Postgres integration tests
```

Useful commands:

| Command                                                                     | Purpose                                                                                               |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `pnpm verify`                                                               | format:check → lint → typecheck → unit tests → reset test DB → integration tests → build → secretlint |
| `pnpm format` / `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` | Individual gates                                                                                      |
| `pnpm db:test:reset` / `pnpm test:integration`                              | Reset `hooklens_test` (with migrations) and run Postgres integration tests                            |
| `pnpm seed:demo`                                                            | Seed demo user + two sources into the dev DB (idempotent)                                             |
| `pnpm --filter @hooklens/api dev`                                           | Run API on `http://localhost:4000` (`/healthz`)                                                       |
| `pnpm --filter @hooklens/web dev`                                           | Run placeholder web app on `http://localhost:3000`                                                    |
| `pnpm --filter @hooklens/worker dev`                                        | Run worker scaffold                                                                                   |
| `docker compose down`                                                       | Stop local Postgres + Redis                                                                           |

## Send a signed event

With the API running, use a source's ingest token and signing secret:

```bash
pnpm --filter @hooklens/api cli:send \
  --url http://localhost:4000/ingest/<token> --secret=<signing-secret> \
  --event payment.succeeded --data '{"amount":100}'
```

The sender prints the server's answer and an idempotency key. If you are unsure an event
arrived (for example after a timeout), run the same command again with
`--idempotency-key <that key>` so it is not stored twice. The script exits `0` when
accepted, `1` when rejected or unanswered, and `2` on invalid arguments (`pnpm --filter`
reports any failure as `1`). Keep the `=` in `--secret=`: a secret may start with `-`.

`--secret` stays in your shell history and is visible in the process list. Use it with
local demo secrets only.

## Repository layout

```text
apps/web             Next.js App Router frontend
apps/api             Hono API + signed ingest + SSE + demo receiver
apps/worker          BullMQ delivery worker
packages/shared      Shared Zod contracts and security utilities
packages/db          Drizzle schema, migrations, DB client, test helpers
docs/specs           PRD and architecture
docs/adr             Architecture Decision Records
docs/ai              Independent reviewer checklist
docs/DELIVERY_PLAN.md  Phases, checkpoints, and progress
AGENTS.md            Rules for AI agents and humans
```

## AI-first development

AI is used to build the project, not shipped as a product feature. Every change flows
through the same loop: spec → short plan → failing test → implementation → `pnpm verify`
→ read-only reviewer subagent → human review/merge. Guardrails are enforced locally by
lefthook (Prettier, secretlint, lint, typecheck, commitlint) and remotely by required
GitHub checks. Agents are explicitly forbidden from weakening gates. Read
[`AGENTS.md`](AGENTS.md) and [`docs/ai/REVIEW_CHECKLIST.md`](docs/ai/REVIEW_CHECKLIST.md).

## Documentation

- [Product requirements](docs/specs/PRD.md)
- [Architecture](docs/ARCHITECTURE.md)
- [ADR 0001 — Monorepo and toolchain](docs/adr/0001-monorepo-and-toolchain.md)
- [ADR 0002 — Application architecture](docs/adr/0002-application-architecture.md)
- [ADR 0003 — Security model](docs/adr/0003-security-model.md)
- [Delivery plan](docs/DELIVERY_PLAN.md)

## License

[MIT](LICENSE)
