# Wave 2 tenancy/security reconciliation — September 7, 2026

Audited main `e6345c656` (PR #1629). IDs below are the JSON finding IDs;
the first two and several later filenames use different numbers. This report
made no production reads/writes and ran no full suite.

| Finding ID | Disposition | Current source and proof |
|---|---|---|
| tenancy-and-security-01 | Fixed before this audit | Demoted-admin exit POST is exempt from coarse admin wall; auth clear also calls `clearAdminImpersonationByCookie`. `ts-02` hunt and `actas-revocation-and-leak` tests pass. |
| tenancy-and-security-02 | Fixed before this audit | Middleware binds verified claim.adminId to session token.id AND token.adminRole ADMIN. Server audit-row validation remains authoritative for identity swap. `ts-01` passes for confined editor/VA and copied/revoked-cookie cases. This does not claim JWT role refresh is instantaneous. |
| tenancy-and-security-03 | Fixed before this audit | Admin GET now gates `topUsers`, `allUsers`, and `brandList` with `canSeeAllUsers`. `ts-03` source guard passes; repair commit `03bf77a2f`. |
| tenancy-and-security-04 | Fixed before this audit | Instagram debug calls `requireAdmin()` before reading configuration. `ts-04` passes. The earlier “public by design” disposition in `03bf77a2f` was superseded by `fbf1d7eae`. |
| tenancy-and-security-05 | Fixed before this audit | Settings PATCH applies `filterUnreadableSettings` with the same grant snapshot used for writable-field filtering; droppedKeys is added afterward. GET uses the same read filter. `ts-05` and current settings route tests pass. |
| tenancy-and-security-06 | Fixed before this audit | Both inspiration insights and playback use the shared reference-video access rule, admitting an actual editor/head-editor seat or eligible creator plan. The ordinary inspiration library is not opened to Lite. `ts-08`, `ts-08b`, and both route suites pass. Prior “play half still blocked” note is stale. |
| tenancy-and-security-07 | Fixed before this audit | Handoff token route rechecks current video identity, non-null handoff, and allowed post status before signing. Cancellation/retraction/unknown-status tests pass (`ts-06` and route suite). Already-issued signed URLs retain their bounded five-minute lifetime. |
| tenancy-and-security-08 | Fixed; fresh isolated real-DB race passed | `startAdminImpersonation` takes an admin-keyed transaction advisory lock before closing old rows and creating the next row. The original `ts-07` passed against the owned disposable QA database on September 7 at 16:42 UTC: three concurrent starts created three audit rows, exactly one remained live during the assertion, and teardown left zero live. See the final verification below. |
| tenancy-and-security-09 | Fixed before this audit | All six named fan-out routes call `adminFanOutRateLimit`; shared helper sets failClosed true before any queue/vendor work. Current helper tests pass. Grepping routes for literal failClosed misses the shared repair. |
| tenancy-and-security-10 | Fixed before this audit | Effective-user swap explicitly clears adminCapabilities and assigns the target's isCreatorEnabled, rather than inheriting either from the real admin. `actas-revocation-and-leak` tests pass. |
| tenancy-and-security-11 | Conditional environment concern; no confirmed current product defect | Both IP helpers intentionally reject client-controlled forwarded-for and use unknown without trusted x-real-ip. Current anti-spoofing tests pass. This audit did not establish that the deployed trusted proxy omits x-real-ip. Do not replace the fallback with spoofable input to make a synthetic missing-proxy scenario pass. If a deployment lacks the trusted header, verify its actual proxy contract before changing key derivation. |
| tenancy-and-security-12 | Confirmed omission; repaired locally in this branch | Malformed rc_* cookies still correctly trigger the presence-based write wall, while inactive-status banners provide no Exit action. The shared refusal notice previously offered only Dismiss. It now offers Exit preview using the existing auth clear route, which clears all three read-only cookies and revokes only signature-verified, actor-owned audit rows. Failed clear keeps retry visible; success refreshes identity without replaying the blocked write. No middleware or business mutation permission changed. |

## Fresh checks and limits

- Eight original source/mock hunt files: 32 tests passed, exit 0
  (`/private/tmp/tenancy-hunts-focused.log`). The DB-writing `ts-07` was not included.
- Nine current focused files: 165 passed, six skipped, exit 0
  (`/private/tmp/tenancy-current-focused.log`). The six are the existing
  describe-level Redis integration cases in `lib/__tests__/rate-limit.test.ts`;
  they are not six silently closed findings. IP derivation and fan-out tests ran.
- Recovery reproduction before repair: two new tests failed, twelve existing
  tests passed (`/private/tmp/tenancy-preview-before.log`). They reproduce the
  absent Exit action and missing preview-role/student cookie clear.
- Recovery checks cover actual signed/tampered tokens, missing session, exact
  actor/record predicates, sibling failure, no business replay, duplicate clicks,
  failed recovery and explicit retry. See adjacent component, route, and
  `lib/community/__tests__/clear-preview-cookies.test.ts` tests.

The new repair is local until merged/deployed by the release owner. Existing
fixes are identified from current source/history, not inferred from old hunt
headers or aggregate full-suite totals. The financial/post/account routes owned
by the other repair lane were not edited.

## New recovery delivery proof

Six focused files: **77 passed, zero skipped, exit 0**
(`/private/tmp/tenancy-preview-expanded.log`); typecheck exit 0
(`/private/tmp/tenancy-tsc-final.log`). The five audit-helper tests use real signed
JWTs and mocked database calls: they prove the emitted ownership predicates,
not a real-database other-owner row mutation result.

Actual local browser middleware/route proof on port 4190: three junk rc_* cookies
made a harmless temporary fixture POST return 403; the real Exit preview action
called the real auth clear endpoint (200), reloaded, removed all three cookies,
and the same fixture POST then returned 200. No provider or business write was
performed. Desktop 1440 and mobile 390 screenshots were opened and inspected:
`/private/tmp/preview-recovery-desktop.png` and
`/private/tmp/preview-recovery-mobile.png`. Temporary harness/fixture routes are
excluded from the commit. Independent parent review cleared the change.


## Remaining conditional checks verified — September 7, 16:45 UTC

The two previously deferred execution paths above now have fresh local evidence. The tested `lib/admin/impersonation.ts` and `lib/rate-limit.ts` files are byte-identical to production main `3ec731b35254415779625f2a15a2cb876ffc4c88` (empty diff from `6be928b1`). No application changes or production writes were needed.

- Original `ts-07-concurrent-actas-starts-orphan-live-rows.test.ts`: **1 passed, zero skipped, exit 0**, 517ms, on the owned `ripplev2_qa_publishjourney` database through the unchanged QA preload. Preflight confirmed the existing synthetic admin and creator actors had the correct roles and zero live sessions. Three audit rows were created at 16:42:25.703–.716 UTC, the concurrent assertion observed exactly one live session, and teardown/readback confirmed zero live. Actor rows and other fixtures were unchanged. Log: `/private/tmp/journey-ts07-current-real-db.log`; aggregate readback: `/private/tmp/journey-ts07-readback-final.log`.
- The six consuming-rate-limiter cases now have an explicit `QA_REAL_REDIS_TESTS=1` opt-in, requiring the guarded local Redis environment. The stale in-memory/fake-timer setup was replaced with real Redis connections, unique per-test keys and scoped deletion/connection cleanup. The window-boundary case changes only the application clock while real Redis executes the pruning script; it does not claim elapsed wall-clock TTL coverage. **14 passed, zero skipped, exit 0**, including all six real Redis cases and eight existing siblings. Cleanup readback found zero fixture keys. Log: `/private/tmp/journey-real-redis-rate-limit-final.log`.
- With the opt-in flag absent, the normal unit contract still passed: **8 passed, six explicitly skipped, exit 0**. This keeps a unit run from silently requiring a Redis service. Those six skips now have the separate real execution proof above, rather than being counted as verified from a skipped suite.

Reproduce the Redis cases only in an existing sealed local lane:

```sh
QA_REAL_REDIS_TESTS=1 QA_LANE=publishjourney QA_PORT=3151 QA_STUB_PORT=4151 scripts/qa/infra/qa.sh vitest lib/__tests__/rate-limit.test.ts
```

The earlier historical test totals and qualifications are retained; this follow-up closes only the two named execution gaps.
