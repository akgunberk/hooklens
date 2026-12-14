## Summary

<!-- What changed and why, in 2–4 bullets. -->

## Spec / plan link

<!-- Link to the acceptance criteria or delivery-plan item this PR completes. -->

## Risk areas

- [ ] Auth / sessions / cookies
- [ ] Authorization / ownership scoping (IDOR)
- [ ] Ingest signature, timestamps, idempotency, rate limits
- [ ] Outbound requests / SSRF / timeouts
- [ ] Database schema or migration
- [ ] Realtime / SSE / Redis pub/sub
- [ ] Frontend accessibility, states, or XSS-sensitive rendering
- [ ] CI, hooks, lint, TypeScript, or test configuration (requires explicit human approval)

## Guardrail evidence

<!-- Paste exact commands run and their results. Do not claim checks you did not run. -->

```text
pnpm verify        ->
pnpm verify:e2e    -> (once available)
```

## Reviewer agent

<!-- Paste blocker/major findings and how they were resolved. -->

## Screenshots / demo notes

<!-- For UI changes: before/after screenshots at 375px and 1440px, or "n/a". -->
