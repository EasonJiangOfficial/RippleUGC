# Runtime capacity alerts

`worker/resource-capacity.ts` is the five-minute runtime check. Invoke it from
both worker processes through the existing cron lock and heartbeat wrapper.
Only the housekeeping process sets `housekeeping: true` and passes the already
constructed BullMQ queue instances. It reads shared Redis, PostgreSQL, ready
queues, and unclaimed EditRequest work. The existing EditTask stale sweep remains
responsible for its separate two-hour legacy pool warning.

Two consecutive readings confirm pressure: CPU, memory, Redis and PostgreSQL
warn at 70%, critical at 85%. Two readings below 60% recover. Ready queue age
warns at five minutes and becomes critical at fifteen; unclaimed EditRequest
wait warns at two hours and becomes critical at four. Missing measurements and
long sample gaps never clear an active incident. Two missing measurements open
a separate visibility warning. Duplicate ticks cannot confirm a condition.

CPU uses cumulative cgroup-v2 usage deltas and the tighter quota/effective cpuset;
memory uses the finite cgroup limit. Tighter ancestors use their own matching
usage counter. Unlimited or unsupported allocation is unknown; host hardware is
never used as an invented container limit. PostgreSQL is server backend count
versus max_connections, not Supavisor/client pool quota. Its SQL has a two-second
local statement timeout. Redis uses live used_memory/maxmemory; zero maxmemory
is unknown capacity, not unlimited headroom.

Both production Railway workers were read-only verified on 2026-09-07 to have
one configured replica in us-east4-eqdc4a. Incident identity is the stable worker
service; CPU counter identity includes deployment and replica. Redis stores
sustained history, with newer process memory preferred after failed Redis writes.
A same-deployment second replica switches container readings to unknown instead
of permitting cross-replica recovery. **Before horizontal scaling, add replica
aggregation**; this guard is visibility protection, not multi-replica telemetry.
The normal service-wide cron lock must remain stable across rolling deploys.

Queue reads never alter jobs. FIFO head supplies waiting order; priorities are
fully scanned up to 100 jobs, otherwise age is unknown. Future delayed jobs are
excluded using the actual delayed sorted-set score, including changeDelay.
Retried/promoted jobs have no dependable historical ready timestamp; their age
is explicitly an observed lower bound. Each queue read has a ten-second total
budget with batches of ten state checks; at most four queues are sampled at once.

WARN/visibility email uses the existing capacity sender with the durable
SystemAlert id, reopen count and severity as its outbox key. Runtime WARNs are
excluded from the persistent-WARN digest. CRITICAL uses only the existing critical
health digest. Failed alert persistence never produces a pretend incident email;
failed delivery retries the same outbox key. Recovery resolves only its metric.

This is runtime headroom, not a billing-cost monitor. The daily storage number is
only SUM(Video.sizeBytes), labeled a partial estimate because raw footage,
deliveries and other objects are omitted. S3 billing/egress and Vercel usage remain
unverified: CloudWatch access was denied. No new provider or paid telemetry API
is called.

Focused proof:
`NODE_OPTIONS=--no-experimental-webstorage npx vitest run lib/capacity/__tests__ lib/health/__tests__/digest.test.ts worker/__tests__/resource-capacity.test.ts`

The optional real-BullMQ suite requires the isolated disposable local Redis on
127.0.0.1:6395 and `CAPACITY_LOCAL_REDIS_PROOF=1`. It accepts no production URL,
uses its own capacity-test prefix, and removes its own queues after the tests.
