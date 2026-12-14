# ADR 0001 — Monorepo, runtime, and toolchain

- Status: Accepted
- Date: 2026-12-14

## Context

Hooklens has a browser app, an HTTP API, a background worker, and shared contracts
and security helpers. The project is a portfolio piece built in a short, fixed window
with AI assistance, so the tooling must be fast, strict, reproducible, and hard for an
agent to bypass.

## Decision

- **Monorepo:** pnpm workspaces (`apps/*`, `packages/*`) with Turborepo for task
  orchestration and caching (`build` → `^build`, `typecheck`/`test` depend on upstream
  builds).
- **Runtime:** Node 24 LTS pinned in `.nvmrc`, CI, and future Docker images. Local
  development on Node 26 also works. `engines.node >= 24`.
- **Package manager:** pnpm 12, pinned through `packageManager` in `package.json`.
  Shared dependency versions live in the pnpm `catalog` in `pnpm-workspace.yaml`.
- **Language:** strict TypeScript across all packages. Services use NodeNext ESM
  (`module`/`moduleResolution: NodeNext`, `.js` extensions in relative imports).
  `apps/web` overrides to `moduleResolution: bundler` for Next.js.
- **TypeScript version:** `~6.0.3`, not 7.x. As of this date `typescript-eslint` and
  `eslint-config-next` declare peer support for TypeScript `<6.1.0`; using TS 7
  would break type-aware linting. Revisit when those tools support TS 7.
- **Linting/formatting:** ESLint 9 flat config with `typescript-eslint`
  `strictTypeChecked` + `stylisticTypeChecked` for services/shared; Next.js flat
  config for `apps/web`; Prettier owns formatting (`eslint-config-prettier` disables
  conflicts). ESLint stays on 9.x because Next.js's bundled React/import/a11y plugins
  do not yet declare ESLint 10 peer support (ESLint 10 itself is available).
- **Tests:** Vitest 5 unit tests in every package from the start. Integration tests
  (Phase 2) and Playwright E2E (Phase 5) extend the same gates.
- **Shared package:** compiles to `dist/` with declarations and exports via package
  `exports`. Consumers import built output, so `turbo` builds dependencies first and
  the root `lint` script builds `@hooklens/shared` before type-aware ESLint runs.

## Consequences

- One lockfile, consistent versions, and cached tasks; adding a package is cheap.
- Backend apps must import shared code through `@hooklens/shared` and rebuild it
  before typechecking/testing; Turborepo encodes that dependency.
- TS 6.0.x misses newer TS 7 features, but keeps type-aware linting working. The pin
  is documented and easy to bump later.
- `apps/web` has its own ESLint config because Next.js ships a purpose-built flat
  config; the root config intentionally ignores `apps/web` to avoid duplicate rules.
