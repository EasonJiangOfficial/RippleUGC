# L-workers-crons — 4 findings to fix

B0 / S2 / M2

## Files this lane OWNS (no other lane may touch them)

- `lib/cron-lock.ts`
- `lib/queue.ts`
- `worker/inspiration-ask.ts`
- `worker/refresh-orchestrator-tick.ts`

---

## 1. [MINOR] same-day scrape dedup rests on a RETAINED completed job, so past removeOnComplete 200 the ids are evicted and a catch-up tick re-spends metered RapidAPI budget

**Symptom:** Past 200 scrapes in a UTC day the oldest daily-<creatorId>-<utcDateKey> job ids are evicted from the completed set, and a catch-up tick re-queues those creators. Doubled metered vendor spend with no signal. MINOR at today's creator count, SERIOUS above ~200 creators/day.

**Cause:** worker/refresh-orchestrator-tick.ts:550-560 treats the retained completed job as the dedup record, while lib/queue.ts:246 sets removeOnComplete {count: 200} on scrapeQueue. The two numbers were never reconciled.

**Invariant:** A dedup key must live somewhere durable, not in a bounded retention window — the same class lib/queue.ts:932 addWithoutCorpse documents from the other direction.

**Repro:** Lane workers_crons, real BullMQ on lane Redis 63804. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/h4-scrape-dedup-eviction.redis.test.ts — 250 completed daily jobs on a throwaway queue with scrapeQueue's exact options; re-adding the first 50 re-queues all 50 (measured: 50 waiting, expected 0) while the last 50 correctly no-op. Reproduced 2026-09-05.

**Failing test:** __tests__/qa/workers-crons/h4-scrape-dedup-eviction.redis.test.ts

---

## 2. [SERIOUS] filmstrip and transcribe use STATIC job ids with retained FAILED jobs, so every later enqueue is a silent no-op and the creator has no way forward

**Symptom:** Once filmstrip-<videoId> (removeOnFail 500) or transcribe-<videoId> (attempts 2, removeOnFail 200) holds a FAILED job, every later enqueue for that video does nothing. POST /api/videos/[id]/filmstrip answers {status:'failed', reason:'render-failed'} forever and the creator's cover picker is dead; POST /api/transcribe returns success and enqueues nothing, until 200-500 newer failures evict the corpse.

**Cause:** lib/queue.ts:1575 filmstripJobId and :302 transcribeJobId are static per video, and lib/queue.ts:932 addWithoutCorpse — the helper written for exactly this — is applied ONLY to videoMirrorQueue (:1014) and videoMirrorWarmQueue (:1154).

**Invariant:** A retained terminal job under a static id makes add() a silent no-op (lib/queue.ts:932-971, verified against bullmq 5.81.2); any queue whose id is static must either use addWithoutCorpse or carry a bucket in the id, and a flow with no way forward must tell the user how to recover.

**Repro:** Lane workers_crons, real BullMQ on lane Redis 63804, real queue objects from lib/queue.ts. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/i1-i2-static-jobid-corpse.redis.test.ts — a local Worker that throws (the stalled-checker / ASR-500 shape), then re-enqueue: measured {state:'failed', waiting:0} where {state:'waiting', waiting:1} is required. Reproduced 2026-09-05.

**Failing test:** __tests__/qa/workers-crons/i1-i2-static-jobid-corpse.redis.test.ts

---

## 3. [MINOR] canPropose is an entitlement decided at the HTTP boundary and never re-derived in the worker

**Symptom:** A user who was MAX when they asked, and is no longer MAX when the worker runs the job, still gets the propose path and its model tier. The queue can hold the job across a downgrade (attempts 2, exponential backoff 15 s, and inspiration-ask can back up).

**Cause:** worker/inspiration-ask.ts:1717-1726 — the comment states the entitlement is 'set by POST /api/inspiration/ask behind requireMaxUser()' and treats that as sufficient; the worker holds row.userId and could re-derive the plan in the same query it already makes.

**Invariant:** An entitlement must be re-derived on the side of the trust boundary that acts on it; a queue payload is a request, not a credential. This is the one entitlement in this subsystem that crosses the queue boundary as data.

**Repro:** Source, no lane needed: lib/queue.ts:525 InspirationAskJobData carries `canPropose?: boolean`; worker/inspiration-ask.ts:1726, :1735, :1769, :1806 all read `job.data.canPropose === true` and never re-check the user's plan. The gate is only POST /api/inspiration/ask's requireMaxUser(). No test written.

---

## 4. [SERIOUS] withCronLock is fail-closed only when ioredis REJECTS; a Redis that accepts the connection and never answers makes SET NX hang forever

**Symptom:** Against a blackholed Redis (docker pause, a half-open connection, a stalled proxy) the tick neither runs nor skips, no warn line is logged, and every later node-cron tick stacks another hung promise. getRetryDeadline, documented as failing OPEN with 0, hangs the same way.

**Cause:** lib/cron-lock.ts:296's fail-closed branch only fires on a rejection. The lock client sets maxRetriesPerRequest: 2 but no commandTimeout, so a command that is never answered never settles.

**Invariant:** 'Missing one tick is far cheaper than running an expensive cron on every replica' (lib/cron-lock.ts:9-33) requires the acquire to TERMINATE. Fix is a commandTimeout or a Promise.race on the acquire.

**Repro:** Any lane. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/b5-blackholed-redis-hangs-acquire.test.ts — a loopback socket that accepts and never replies; both cases return HUNG at the 10 s race cap instead of {ran:false}/0. Reproduced 2026-09-05 (the prior hunter also measured it with docker pause on the lane at 12 s).

**Failing test:** __tests__/qa/workers-crons/b5-blackholed-redis-hangs-acquire.test.ts

---

