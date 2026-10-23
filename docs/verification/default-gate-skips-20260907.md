# Default gate skipped-case inventory — 2026-09-07

The release receipt had 43,834 passing tests and 40 skipped tests (9 whole files skipped). A skip is not evidence of a defect or a passing runtime check. This inventory reconciles every skipped case with its source guard. No full suite was rerun for this audit.

## Exact count

| File (relative to repository) | Cases | Guard / disposition |
| --- | ---: | --- |
| `lib/__tests__/rate-limit.test.ts` | 6 | Historical unconditional skip; separate agent owns conversion to explicit disposable Redis proof. Its reported 14-case run includes these six. |
| `__tests__/api/early-bird-route.test.ts` | 1 | Removed product placeholder; retained historical skip. |
| `__tests__/components/EarlyBirdSpotsLeft.component.test.tsx` | 1 | Removed product placeholder; retained historical skip. |
| `app/api/marketplace/saved/slugs/__tests__/route.test.ts` | 3 | Original removed directory behavior. Current 404 assertion runs normally. |
| `__tests__/safe-browsing-deceptive-surface.test.ts` | 3 | Deferred separate portfolio-domain contract; retired portfolio builder is not being restored. |
| `lib/agent/__tests__/ripple-agent-phrasing.test.ts` | 5 | Requires `GROQ_API_KEY`: four ten-phrase live matrices and one owner-sentence case. No live provider run in this audit. |
| `lib/payout/__tests__/wise-sandbox-smoke.test.ts` | 4 | Requires Wise sandbox API token; real profile/connection smoke. |
| `lib/payout/__tests__/paypal-sandbox-smoke.test.ts` | 4 | Requires PayPal sandbox client ID and secret; real token/connection smoke. |
| `lib/payout/__tests__/paypal-partner-sandbox-smoke.test.ts` | 3 | Requires PayPal partner sandbox client ID, secret and partner ID; includes referral creation. |
| `components/posts/composer/__tests__/batch-caption-db-proof.test.tsx` | 1 | Explicit `CAPTION_DB_PROOF` and disposable URL; verified below. |
| `scripts/qa/guard/__tests__/qa-preflight.test.ts` | 2 | Only applicable when this checkout contains `.env.qa`; covered by the sealed editor-journey 178-case guard receipt at `61d3d41c7`. |
| `lib/capacity/__tests__/queue-pressure.real-redis.test.ts` | 3 | `CAPACITY_LOCAL_REDIS_PROOF=1`, fixed disposable localhost Redis6395; verified below. |
| `lib/alerts/__tests__/heartbeat-monitor.real-redis.test.ts` | 2 | `HEARTBEAT_LOCAL_REDIS_PROOF=1`; exact separate-process tests already passed. |
| `lib/worker/__tests__/cron-observations.real-redis.test.ts` | 2 | Same explicit local Redis opt-in; exact lock/monotone-observation tests already passed. |

Total: **40 = 6 rate-limit + 8 retired/deferred + 16 external-provider + 10 local-fixture**. Outside the rate-limit lane the count is **34**, not 33. Missing sandbox credentials are not proof that the current manual payout workflow is broken. No legacy product was re-enabled and no provider request, payment, notification or production write was made.

## Local-fixture proof

The four heartbeat/cron cases have an existing exact receipt documented in [the independent observer verification](independent-observer-registry-storage-20260907.md): actual disposable Redis, lock contenders and separate process outages; alert persistence and storage mocked for the blackout test. They were not needlessly repeated.

The two QA-worktree detection cases ran within the editor-journey full 178-case guard proof. They intentionally skip in a release checkout without `.env.qa`.

The three queue cases were run under `scripts/qa/infra/qa.sh`, lane `waveoneverify`, one worker, with the existing disposable `ripple-capacity-test-redis` bound only to localhost6395. All three passed. Tests create unique queue names and remove only those queues; no global Redis flush or container stop. Receipt: `/private/tmp/ripple-skipped-queue-proof.log`.

The caption proof used the same sealed lane and an explicit URL checked to be localhost and exactly `ripplev2_qa_waveoneverify` before launching the test. Original test failed before upload: its old clips-first steps no longer matched the reference-first wizard. The test now follows the actual reference-first flow, replaces the reference-derived caption in the per-video field, injects the failed clip upload, and reads the creator-owned row back from real PostgreSQL. This updates only the test, not application behavior. The fetch seam applies real database writes but is not the actual API route; the claim is composer-to-database caption persistence across that seam. Owned fixture rows are removed by teardown.

Before receipt: `/private/tmp/ripple-skipped-caption-proof.log`. Final receipt: `/private/tmp/ripple-skipped-caption-after.log`. The default gate keeps these fixture guards; dedicated opt-in proof is not a reason to point normal tests at a database.

Final new dedicated results: queue **3 passed**, caption **1 passed**, both exit0. Default-mode caption guard plus adjacent batch composer suite: **44 passed, 1 intentionally skipped**, exit0 (`/private/tmp/ripple-skipped-caption-default.log`). Across current dedicated checks and existing exact receipts, all **10 local-fixture cases** have scoped evidence. The 16 provider cases remain credential-gated; this audit does not turn their skip into a provider-health claim.
