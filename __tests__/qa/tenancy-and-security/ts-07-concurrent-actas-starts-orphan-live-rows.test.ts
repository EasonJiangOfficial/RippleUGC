/**
 * tenancy-and-security-07 — "ONE live act-as session per admin" does not hold
 * under concurrency: three simultaneous starts leave three LIVE audit rows and
 * three independently-valid cookies, and Exit revokes only the one presented.
 *
 * lib/admin/impersonation.ts:222-226 states the invariant and enforces it with
 * an `updateMany {adminId, endedAt: null}` inside the same transaction that
 * creates the new row (:226-235). Under Read Committed, N concurrent
 * transactions each see the pre-existing set and none sees the others'
 * uncommitted inserts, so all N inserts land LIVE.
 *
 * Why it matters: `endAdminImpersonation` (:289-292) closes rows scoped to the
 * claim's own `sessionId`, so pressing Exit revokes ONE of the N. The remaining
 * cookies keep validating (all four conjuncts still hold) until some LATER
 * start happens to sweep them. Server-side revocation is the whole security
 * story of act-as, and after a double-submit it revokes a fraction. The audit
 * table simultaneously reports N overlapping live sessions for one admin.
 *
 * BLACK-BOX REPRO, measured on lane `tenancy_and_security`
 * (db ripplev2_qa_tenancy_and_security, app :3104, stub :4104, WORKER_ROLES none),
 * one clean full-admin cookie jar for admin@qa.ripple.local:
 *
 *   for i in 1 2 3; do curl -sS -b jar -c /dev/null -X POST \
 *     -H 'content-type: application/json' -d '{"userId":"qa-ts-plain"}' \
 *     -o /dev/null -w '%{http_code} ' \
 *     http://localhost:3104/api/admin/impersonate & done; wait
 *   -> 200 200 200
 *   SELECT "adminId", count(*) FILTER (WHERE "endedAt" IS NULL) AS live
 *     FROM "AdminImpersonationSession" GROUP BY 1;
 *   -> qa-user-admin | 3          (the invariant says 1)
 *   POST /api/admin/impersonate/exit  -> 200 {"ok":true};  live = 2
 *
 * A later successful start does sweep the strays, so the window is "until this
 * admin acts-as again" — except when the admin was demoted meanwhile, which is
 * tenancy-and-security-02, and then the rows are LIVE forever.
 *
 * Runs against THIS LANE'S DATABASE and reuses the seed's own accounts
 * (qa-user-admin, qa-ts-plain) so it creates no extra users. RED at v2/qa HEAD.
 *
 * ⚠️ ENVIRONMENT, 2026-09-05: while several hunt lanes share `ripple-qa-db`
 * (93 of 100 connection slots in use, measured), Prisma's default pool
 * (num_cpus*2+1 per client) cannot open three concurrent connections and the
 * query engine answers `PANIC: called Option::unwrap() on a None value`
 * instead of queueing. That is a QA-infrastructure limit, not the defect: run
 * this file when your lane is the only one up, or after
 * `scripts/qa/infra/down.sh <other lanes>`. The BLACK-BOX repro above needs no
 * spare slots and is the primary evidence.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { startAdminImpersonation } from "@/lib/admin/impersonation";

const ADMIN = "qa-user-admin";
// ⚠️ NOT `qa-ts-plain`. The docblock above claims this file "reuses the seed's
// own accounts (qa-user-admin, qa-ts-plain)" — measured 2026-09-06, that is
// false: `qa-ts-plain` is a user the hunter created BY HAND in their own lane
// and it is in no seed, so against the shared hunt database every
// `startAdminImpersonation` returned its 404 "User not found" branch. That
// branch resolves (it returns `{error: NextResponse}` rather than throwing), so
// three "successful" starts wrote ZERO rows and the test read `live = 0` — an
// assertion failure that looks exactly like the over-closing bug it is meant to
// catch, while never reaching the transaction it is testing at all.
// `qa-user-creator-tenancy` is in the seed and is role CREATOR / adminRole USER,
// so it passes the "target exists" and "not another admin" guards and the
// concurrency assertion below is actually exercised.
const TARGET = "qa-user-creator-tenancy";

const closeAll = () =>
  prisma.adminImpersonationSession.updateMany({
    where: { adminId: ADMIN, endedAt: null },
    data: { endedAt: new Date() },
  });

beforeAll(closeAll);
afterAll(closeAll);

describe("tenancy-and-security-07: one live act-as row per admin, even under a race", () => {
  it("leaves exactly one LIVE row after three concurrent starts", async () => {
    // Warm the pool first. The shared QA Postgres runs several lanes at once
    // and Prisma opens connections lazily; three cold parallel calls can hit
    // the server's slot ceiling and the engine panics instead of queueing.
    await prisma.user.findUnique({ where: { id: TARGET }, select: { id: true } });

    // Positional, per lib/admin/impersonation.ts:153-156
    // (adminId, targetUserId, reason?) — NOT an options object.
    await Promise.all([
      startAdminImpersonation(ADMIN, TARGET),
      startAdminImpersonation(ADMIN, TARGET),
      startAdminImpersonation(ADMIN, TARGET),
    ]);

    const live = await prisma.adminImpersonationSession.count({
      where: { adminId: ADMIN, endedAt: null },
    });
    expect(live).toBe(1);
  });
});
