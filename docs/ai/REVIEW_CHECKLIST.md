# Independent Review Checklist

Used by the read-only `reviewer` subagent on every diff. The reviewer does not edit
files. Findings are listed in severity order with **file:line**, evidence, and a
concrete failure scenario. Approve when no blocker or major finding remains.

## How to review

1. Read the task's acceptance criteria in `docs/specs/PRD.md`, the delivery plan, and
   the relevant ADRs.
2. Inspect the diff (`git diff`, `git status`, new/deleted files) and the surrounding
   code needed to judge it.
3. Check every section below. Do not report style issues Prettier/ESLint already own.
4. Verify guardrail files were not weakened. Treat any weakening as a **blocker**
   unless the task explicitly asked for it.
5. Output: findings in severity order, then a short "checked / no findings" list and
   a final verdict (`approve`, `approve with nits`, `changes required`).

Severity: **blocker** = security hole, data loss, broken core flow, weakened gate;
**major** = incorrect behavior, missing failure-path test, serious a11y/UX defect;
**minor** = small correctness/maintainability gap; **nit** = optional polish.

## 1. Spec alignment and scope

- Does the diff meet the acceptance criteria? Any missing or partial behavior?
- Any out-of-scope features, unrelated refactors, or new runtime dependencies without
  justification?
- Are docs/specs/ADRs updated when behavior or decisions changed?

## 2. Correctness and edge cases

- Happy path, empty states, duplicate actions, retries, timeouts, and race conditions.
- Pagination/filter boundaries, ordering, null handling, timestamps/timezones.
- Idempotency: duplicate ingest keys do not double-enqueue or corrupt state.
- Worker: attempt counting, final-attempt detection, status transitions, replay
  resets, crash safety assumptions stated honestly.
- Frontend: stale query state, SSE cleanup on unmount, reconnect/refetch gaps,
  optimistic updates rolled back on error.

## 3. Security (OWASP-aligned)

- **A01 Broken access control:** every source/event/delivery/replay/SSE path scoped by
  session user; IDOR tests present; no trust in client-supplied user IDs.
- **A02 Cryptographic failures:** HMAC over raw bytes, timing-safe compare, timestamp
  skew, AES-GCM random IVs, Argon2id parameters, hashed session tokens, no secrets in
  logs/responses/tests, `.env` not committed.
- **A03 Injection:** Drizzle parameterization, no dynamic SQL, no raw HTML rendering
  of payloads or destination responses, safe JSON viewer.
- **A04 Insecure design:** rate limits, size limits, timeouts, retry caps, SSRF
  limitations documented; replay requires auth.
- **A05 Misconfiguration:** CORS allowlist + credentials, Origin checks, security
  headers, cookie flags correct for environment, no debug endpoints leaking data.
- **A07 Auth failures:** generic login/ingest errors, session expiry/revocation,
  logout clears cookie and DB session.
- **A08 Integrity:** lockfile updated, no unexpected install scripts, CI gates intact.
- **A09 Logging:** useful server logs without secrets/passwords/tokens/payload bodies.
- **A10 SSRF:** destination URL scheme validation, redirect handling, documented
  private-network policy.

## 4. Tests

- New behavior has tests for success, failure, and authorization/validation edges.
- Tests assert behavior and meaningful outcomes, not just snapshots or mocks.
- No `.skip`, `.only`, deleted assertions, lowered thresholds, or relaxed configs.
- Integration tests use real Postgres/Redis where behavior depends on them.
- UI changes include/update Playwright E2E and axe checks once available.

## 5. Frontend quality and accessibility

- Loading, empty, error, and partial-data states exist and are usable.
- Keyboard: all interactive controls focusable and operable; dialogs trap/restore
  focus; Escape closes; visible focus styles; semantic landmarks/headings/labels.
- Contrast AA, status not conveyed by color alone, reduced-motion respected,
  responsive at 375/768/1440 with no overflow/clipping.
- No `dangerouslySetInnerHTML`, `innerHTML`, or unsanitized URLs (`javascript:`).
- Reasonable query keys/cache invalidation; no unnecessary re-renders or leaks.

## 6. Backend and data quality

- Inputs and outputs validated; error envelope consistent; status codes correct.
- Database constraints/indexes support invariants (idempotency, FKs, ordering).
- No N+1 queries on list/detail screens; transactions used where atomicity matters.
- Logging/observability: failures are diagnosable without leaking sensitive data.
- Performance: payload limits, timeouts, cursor pagination, bounded lists.

## 7. Maintainability

- Clear names, small functions, no dead code, no duplicated business rules where a
  shared helper exists, no commented-out code or stray debug output.
- Types are honest: no unjustified `any`/casts/non-null assertions/ts-ignore.
- Error handling does not swallow failures silently.

## 8. Guardrail integrity

- No weakened CI workflows, lefthook jobs, tsconfig strictness, ESLint rules,
  Vitest/Playwright config, coverage thresholds, or secretlint ignore entries.
- New ignores/exceptions are narrow, justified, and approved by the human.
