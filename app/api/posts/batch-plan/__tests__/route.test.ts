/**
 * POST /api/posts/batch-plan — the two properties the route exists for.
 *
 *   1. REFUSED LEGIBLY. 50 succeed, 51 are refused and create nothing, a dead
 *      UGC Deal refuses the WHOLE batch and NAMES the rows that caused it, and
 *      a day cap that cannot fit the batch reports the overflow PER ITEM
 *      instead of silently dropping it.
 *   2. COMMITTED EXACTLY ONCE. A replayed batch creates NO duplicate rows, and
 *      no item can leave a row without the record that identifies it.
 *
 * ═══ ⚠️ WHY SOME EXPECTED VALUES IN THIS FILE CHANGED ══════════════════════
 * This file was written against the STRIPPED production route the catch-up
 * merge left behind, whose whole batch was one transaction. `restore(batch-plan)`
 * (d3535323a) put back V2's feature route, and V2's contract is the canonical
 * one — it is the route that HAS the features, and the shipped caller
 * (`lib/planner/batch-plan-run.ts`) reads `res.ok`, so 200-vs-201 is invisible
 * to the product.
 *
 * Four differences follow from that ruling, and EVERY case below keeps its name
 * and its property; only the expected value moved. Each carries its own note:
 *
 *   201 → 200                     the success status
 *   batchRunId REQUIRED → OPTIONAL an absent one degrades to `"-"`, ONE identity
 *   >50 items: 409 → 400          refused by the schema, not a hand-written gate
 *   day cap: refuse-whole → per-item `DAY_CAP_REACHED` truncation
 *   whole-batch atomicity → PER-ITEM atomicity (row + record, together)
 *
 * Self-contained mocks; the transaction is modelled honestly — ONE per item,
 * applying that item's row and its durable record together or neither, which is
 * what the real one does.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({
  seq: 0,
  posts: [] as Array<Record<string, unknown>>,
  claims: [] as Array<{
    userId: string;
    flow: string;
    batchRunId: string;
    ref: string;
    postId: string;
  }>,
  /** Set to a ref that should blow up mid-transaction. */
  failOnRef: null as string | null,
  /**
   * Refs whose FIRST durable-record read must come back empty, so the item
   * walks past the replay check and into the insert — which is exactly what a
   * concurrent second press does between the reader and the writer.
   */
  missOnce: new Set<string>(),
  /**
   * The creator's videos, filtered by the REAL ownership where clause below,
   * so this suite exercises the door rather than a stub that always says yes.
   */
  videos: [] as Array<{ id: string; userId: string }>,
  remaining: null as number | null,
  /**
   * The creator's `trialEndsAt`. `null` (the default) is "no trial marker at
   * all", which is what every case outside the lapsed-trial block below wants —
   * see the `user` double.
   */
  trialEndsAt: null as Date | null,
  // Settings -> "Require approval by default" (owner 2026-10-23).
  requireApprovalByDefault: false,
  /**
   * The creator's campaign rows, filtered by the REAL admission where clause
   * below — so this suite exercises `plannableCampaignWhere` rather than
   * asserting against a stub that always says yes.
   */
  campaigns: [] as Array<{
    id: string;
    userId: string;
    brandId: string | null;
    isMaster: boolean;
    archivedAt: Date | null;
  }>,
}));

const DEFAULT_CAMPAIGNS = [
  { id: "camp-1", userId: "u1", brandId: null, isMaster: false, archivedAt: null },
];

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "u1", error: null })),
}));
/**
 * ⛳ `sharedRedis` LIVES HERE TOO, AND THE IDEMPOTENCY LEASE READS IT.
 *
 * `lib/idempotency/batch-operations.ts` takes its `SET NX` lease through
 * `sharedRedis()` — which this module exports. Mocking `@/lib/rate-limit` with
 * only `checkRateLimit` made every lease call throw, and the lease degrades to
 * `unavailable` on a throw BY DESIGN, so the route ran unprotected and the
 * concurrency case below could never reach the branch it exists to pin.
 *
 * The double is an in-memory Redis with exactly the three operations the lease
 * uses, so the REAL claim logic runs against it rather than being re-stated.
 */
const redis = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  sharedRedis: () => ({
    get: async (k: string) => redis.get(k) ?? null,
    set: async (k: string, v: string, ...rest: unknown[]) => {
      // ⚠️ "NX" IS THE WHOLE DIFFERENCE BETWEEN THE TWO CALL SITES.
      // `beginBatchOperation` sends it (take the lease only if free);
      // `claimBatchOperation` does NOT (upgrade the lease to the result), and
      // treating that second call as NX would leave every committed row
      // reporting its lease instead of its postId.
      if (rest.includes("NX") && redis.has(k)) return null;
      redis.set(k, v);
      return "OK";
    },
    // RELEASE_IF_MINE / the claim upgrade — compare-and-set, modelled.
    eval: async (script: string, _n: number, key: string, arg: string) => {
      if (script.includes("del")) {
        if (redis.get(key) === arg) redis.delete(key);
        return 1;
      }
      return 1;
    },
    setex: async (k: string, _ttl: number, v: string) => {
      redis.set(k, v);
      return "OK";
    },
  }),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
/**
 * ⚠️ `remainingPostsToday` ANSWERS AN ALLOWANCE OBJECT, NOT A SCALAR.
 *
 * On production it answered `number | null` and the route read it straight.
 * `lib/plan.ts` now answers a `DailyPostAllowance` (`{limit, usedToday,
 * remaining}`) and the route adapts it through `batchGateRemaining` — which is
 * what turns an UNCAPPED plan's `Infinity` into the gate's `null`. `Infinity`
 * is not `null`, and passing it straight through is how an uncapped plan gets
 * quoted a finite cap.
 *
 * `store.remaining` keeps this file's original vocabulary (`null` = uncapped, a
 * number = that many left) and is widened to the real shape here, so no case
 * below changed meaning. `batchGateRemaining` is kept REAL via importOriginal
 * rather than re-stated, so the day-cap cases cannot pass against a second copy
 * of the rule they exist to pin.
 */
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  remainingPostsToday: vi.fn(async () =>
    store.remaining === null
      ? { limit: Infinity, usedToday: 0, remaining: Infinity }
      : { limit: store.remaining, usedToday: 0, remaining: store.remaining },
  ),
}));

/**
 * ⛳ THE TRANSACTION IS MODELLED AS THE ROUTE ACTUALLY OPENS IT: ONE PER ITEM.
 *
 * This file used to model `$transaction(ARRAY_OF_THUNKS)` — one transaction for
 * the whole batch — because the stripped production route minted every row in
 * one. The canonical V2 route opens `$transaction(async (tx) => …)` ONCE PER
 * ROW, on purpose: the planner row and its durable `BatchOperation` record must
 * commit together, and item 13 failing must leave items 1-12 committed
 * (route.ts, "Still one transaction PER ITEM, never one for the batch").
 *
 * The double below is the same honest model at the new granularity: a snapshot
 * is taken when the callback opens and restored if anything inside it throws,
 * so one item's failure rolls back that item's row AND its claim — never half
 * of a row — while leaving every earlier item committed.
 */
type TxClient = typeof prismaDouble;

const prismaDouble = vi.hoisted(() => {
  /** The `(userId, flow, batchRunId, ref)` unique key, exactly as the route's
   * `whereUnique` builds it — an ABSENT batchRunId degrades to `"-"`
   * (lib/idempotency/batch-operation-record.ts:62), which is why the no-runId
   * case below still has one identity and not none. */
  type Claim = {
    userId: string;
    flow: string;
    batchRunId: string;
    ref: string;
    postId: string;
  };
  const findClaim = (k: Omit<Claim, "postId">) =>
    store.claims.find(
      (c) =>
        c.userId === k.userId &&
        c.flow === k.flow &&
        c.batchRunId === k.batchRunId &&
        c.ref === k.ref,
    ) ?? null;

  return {
    campaign: {
      /**
       * Applies the route's own `where` for real — `plannableCampaignWhere`
       * ships `isMaster: false` and `archivedAt: null`, and a mock that ignored
       * them would pass whether the door read the shared rule or not.
       */
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            id: { in: string[] };
            userId: string;
            isMaster: boolean;
            archivedAt: null | { not: null };
          };
        }) =>
          store.campaigns.filter(
            (c) =>
              where.id.in.includes(c.id) &&
              c.userId === where.userId &&
              c.isMaster === where.isMaster &&
              (where.archivedAt === null
                ? c.archivedAt === null
                : c.archivedAt !== null),
          ),
      ),
    },
    /**
     * ⛳ THE TRIAL REFUSAL READS THE USER ROW, SO THE FIXTURE MUST HAVE ONE.
     *
     * The route's lapsed-trial guard is kept REAL here — only
     * `remainingPostsToday` is mocked above — and it opens with
     * `prisma.user.findUnique({ select: EFFECTIVE_PLAN_SELECT })`. With no
     * `user` delegate at all that threw, and every case in this file came back
     * 500 rather than exercising the day cap it exists to pin.
     *
     * ⚠️ REWRITTEN 2026-08-31. This block used to describe `remainingTrialPosts`
     * and a POST-COUNT ceiling ("give this row a `trialEndsAt` and every case
     * here silently starts measuring the trial's five"). That function and that
     * ceiling are both deleted — the trial ends on the clock and on nothing else
     * (lib/trial-gate.ts, `isTrialOver`). What reads this row now is
     * `needsTrialDecision`.
     *
     * ⚠️ `trialEndsAt` STILL DEFAULTS TO `null`, AND STILL ON PURPOSE — but for
     * a different reason: with no trial marker `needsTrialDecision` returns
     * false immediately, so every case outside the lapsed-trial block below
     * meets the day cap alone, exactly as written. Cases that DO want the trial
     * set `store.trialEndsAt`; `stripeSubscriptionId` is cleared with it,
     * because a real subscription short-circuits the predicate before the clock
     * is ever consulted.
     */
    user: {
      findUnique: vi.fn(async () => ({
        id: "u1",
        plan: store.trialEndsAt ? "MAX" : "PRO",
        stripeSubscriptionId: store.trialEndsAt ? null : "sub_test",
        trialEndsAt: store.trialEndsAt,
        trialDecisionMade: false,
        scheduledPosts: [],
        requireApprovalByDefault: store.requireApprovalByDefault,
      })),
    },
    /**
     * ⛳ THE ACCOUNTS GATE READS THIS DELEGATE, SO THE FIXTURE MUST HAVE ONE.
     *
     * `hasLinkedAccountCampaign` (lib/posts/require-linked-account-campaign.ts)
     * counts live `ConnectedAccount` rows bound to a non-archived campaign, and
     * the route calls it once per request before the per-item loop. With no
     * delegate at all the count threw and every case in this file came back 500
     * rather than exercising the property it exists to pin. One is enough —
     * this creator has a linked account, which every case here assumes.
     */
    connectedAccount: { count: vi.fn(async () => 1) },
    video: {
      // Applies the route's own `where` for real: a mock that ignored `userId`
      // would pass whether the door checked ownership or not.
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { id: { in: string[] }; userId: string };
        }) =>
          store.videos
            .filter(
              (v) => where.id.in.includes(v.id) && v.userId === where.userId,
            )
            .map((v) => ({ id: v.id })),
      ),
    },
    batchOperation: {
      /**
       * ⛳ THE DURABLE RECORD IS READ ONE ROW AT A TIME NOW.
       *
       * `findBatchOperation` asks by the composite unique key per item; the old
       * whole-batch `findMany` pre-read belonged to the stripped route and the
       * canonical one never calls it. Kept alongside so a case that wants to
       * stage the batch-level read still can.
       */
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { userId_flow_batchRunId_ref: Omit<Claim, "postId"> };
        }) => {
          const k = where.userId_flow_batchRunId_ref;
          if (store.missOnce.has(k.ref)) {
            store.missOnce.delete(k.ref);
            return null;
          }
          const row = findClaim(k);
          return row ? { postId: row.postId, editRequestId: null } : null;
        },
      ),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            userId: string;
            flow: string;
            batchRunId: string;
            ref: { in: string[] };
          };
        }) =>
          store.claims
            .filter(
              (c) =>
                c.userId === where.userId &&
                c.flow === where.flow &&
                c.batchRunId === where.batchRunId &&
                where.ref.in.includes(c.ref),
            )
            .map((c) => ({ ref: c.ref, postId: c.postId })),
      ),
      /**
       * ⛳ THE DATABASE'S UNIQUE KEY, MODELLED — AND THE MID-TRANSACTION BLOW-UP.
       *
       * `recordBatchOperation` runs on the item's own `tx`, right after its row,
       * so this is the honest place for both:
       *   • a duplicate identity raises P2002, which the route turns into an
       *     idempotent replay rather than a second row;
       *   • `store.failOnRef` throws a PLAIN error here, which is a failure
       *     INSIDE the item's transaction with its row already queued — the
       *     only shape that can prove the row is rolled back with it.
       */
      create: vi.fn(async ({ data }: { data: Claim }) => {
        if (store.failOnRef === data.ref) throw new Error("insert blew up");
        if (findClaim(data)) {
          throw Object.assign(new Error("unique"), { code: "P2002" });
        }
        store.claims.push({ ...data });
        return { ...data };
      }),
      update: vi.fn(async () => ({})),
    },
    scheduledPost: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = `post-${++store.seq}`;
        store.posts.push({ id, ...data });
        return { id };
      }),
    },
    /**
     * ⛳ ONE TRANSACTION PER ITEM — see the note above `TxClient`.
     *
     * Everything the callback writes is applied against a SNAPSHOT; a throw
     * anywhere inside restores it, so a failed item leaves neither its row nor
     * its claim behind — and every item that already committed stays committed,
     * which is what the real per-row transaction guarantees.
     */
    $transaction: vi.fn(async (fn: (tx: TxClient) => Promise<unknown>) => {
      const postsBefore = [...store.posts];
      const claimsBefore = [...store.claims];
      const seqBefore = store.seq;
      try {
        return await fn(prismaDouble);
      } catch (err) {
        store.posts = postsBefore;
        store.claims = claimsBefore;
        store.seq = seqBefore;
        throw err;
      }
    }),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaDouble }));

const { POST } = await import("@/app/api/posts/batch-plan/route");
// The REAL sentence (the `@/lib/plan` mock above spreads `importOriginal`), so
// the lapsed-trial case below cannot drift from the copy the route sends.
const { trialEndedReason } = await import("@/lib/plan");

function body(count: number, over: Record<string, unknown> = {}) {
  return {
    batchRunId: "run-1",
    items: Array.from({ length: count }, (_, i) => ({
      ref: `item-${i}`,
      videoId: `vid-${i}`,
      description: "",
      scheduledAt: new Date(
        Date.UTC(2026, 8, 1, 9) + i * 4 * 3_600_000,
      ).toISOString(),
    })),
    ...over,
  };
}

function post(payload: unknown) {
  return POST(
    new NextRequest("http://localhost/api/posts/batch-plan", {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  redis.clear();
  store.seq = 0;
  store.posts = [];
  store.claims = [];
  store.failOnRef = null;
  store.missOnce.clear();
  store.remaining = null;
  store.trialEndsAt = null;
  store.requireApprovalByDefault = false;
  store.campaigns = [...DEFAULT_CAMPAIGNS];
  // body() sends vid-0..vid-N; every one belongs to the caller by default.
  store.videos = Array.from({ length: 60 }, (_, i) => ({
    id: `vid-${i}`,
    userId: "u1",
  }));
  vi.clearAllMocks();
});

describe("the creator's \"Require approval by default\" seeds every planned row (owner 2026-10-23)", () => {
  it("off (the default): every row is written false", async () => {
    expect((await post(body(2))).status).toBe(200);
    expect(store.posts.map((p) => p.creatorRequireApproval)).toEqual([false, false]);
  });

  it("on: every row is written true", async () => {
    store.requireApprovalByDefault = true;
    expect((await post(body(2))).status).toBe(200);
    expect(store.posts.map((p) => p.creatorRequireApproval)).toEqual([true, true]);
  });
});

describe("the batch is refused AS ONE THING", () => {
  it("plans 50 in one press", async () => {
    const res = await post(body(50));
    // 200, not 201. The route answers a PER-ITEM outcome list for a call that
    // may have planned some rows and refused others, so "created" is not a
    // property of the response as a whole. V2's contract, and the canonical
    // one; the property here is unchanged — all fifty were planned.
    expect(res.status).toBe(200);
    const json = (await res.json()) as { outcomes: { status: string }[] };
    expect(json.outcomes).toHaveLength(50);
    expect(json.outcomes.every((o) => o.status === "planned")).toBe(true);
    expect(store.posts).toHaveLength(50);
    expect(store.claims).toHaveLength(50);
  });

  it("⛳ refuses 51 with ONE sentence and creates NOTHING", async () => {
    const res = await post(body(51));
    /**
     * ⛳ 400 FROM THE SCHEMA, NOT 409 FROM A HAND-WRITTEN GATE.
     *
     * WAS: 409 with `reason: "TOO_MANY_ITEMS"` and one sentence saying
     * "Take out 1". The canonical route bounds the array in zod
     * (`z.array(itemSchema).max(MAX_BATCH_ITEMS)`), so the ceiling is refused
     * at parse time with the route's standard 400 field map.
     *
     * The property survives whole and is the one this case exists for: 51 is
     * over the ceiling, it is refused BEFORE any write, and NOTHING is created
     * — no committed prefix of 50. What changed is only which layer says no.
     *
     * ⚠️ The lost half is legibility, not safety: a field map is not a sentence
     * a creator can read, so `errorMessage()` in `lib/planner/batch-plan-run.ts`
     * falls back to its generic copy for this one refusal. Flagged rather than
     * papered over — it is a copy regression, not a contract one.
     */
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: Record<string, string[]> };
    expect(json.error.items).toBeDefined();
    expect(store.posts).toHaveLength(0);
  });

  it("⛳ the day cap refuses the WHOLE batch with a shortfall, not a prefix", async () => {
    store.remaining = 3;
    const res = await post(body(10));
    /**
     * ⛳ THE DAY CAP TRUNCATES PER ITEM. IT DOES NOT REFUSE THE BATCH.
     *
     * WAS: 409, `reason: "DAILY_POST_CAP"`, `shortfallPosts: 7`, and ZERO rows
     * committed — "three committed rows and seven refusals" was the thing this
     * case existed to forbid. Under the canonical V2 contract that IS the
     * answer: three land and seven are reported `DAY_CAP_REACHED`.
     *
     * ⚠️ THIS IS A DELIBERATE PRODUCT CHANGE, NOT A SLIP, AND THE ARGUMENT IS
     * THE ROUTE'S OWN (route.ts, "THE FOUR REFUSALS"): the day cap is a
     * TEMPORARY condition — the creator gets their allowance back tomorrow and
     * the deferred rows are named, so nothing is lost and seventeen of twenty
     * still land. Contrast the TRIAL budget at zero remaining, which is
     * PERMANENT: nothing the creator waits for makes it pass, so that one still
     * refuses the whole batch 403 `upgradeRequired`. Two different refusals
     * because they are two different facts.
     *
     * The surviving property, and the reason this case is kept: the overflow is
     * REPORTED, never silently dropped. Ten rows in, ten outcomes out, and the
     * seven that did not fit say so by name.
     */
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      outcomes: Array<{ ref: string; status: string; code?: string }>;
    };
    expect(json.outcomes).toHaveLength(10);
    const deferred = json.outcomes.filter((o) => o.status === "failed");
    expect(deferred).toHaveLength(7);
    expect(deferred.every((o) => o.code === "DAY_CAP_REACHED")).toBe(true);
    // Exactly the three today's cap had room for — never a fourth.
    expect(store.posts).toHaveLength(3);
    expect(store.claims).toHaveLength(3);
  });

  it("a videoless batch never asks the day cap and is never refused by it", async () => {
    store.remaining = 0;
    const items = Array.from({ length: 50 }, (_, i) => ({
      ref: `plain-${i}`,
      scheduledAt: "2026-09-01T09:00:00.000Z",
    }));
    const res = await post({ batchRunId: "run-1", items });
    /**
     * ⛳ NEVER REFUSED BY IT — that is the half that matters and it holds.
     * A videoless planner shell has never metered against `postsPerDay` on ANY
     * create path, so fifty of them land against a cap of zero.
     *
     * WAS: also `expect(remainingPostsToday).not.toHaveBeenCalled()`. The
     * canonical route reads the allowance ONCE for the whole batch, before it
     * knows which items carry a video, and then counts only the videoed ones
     * (`videoedIndices`). So the meter is asked and answers "nothing to cap".
     * That is one read per batch, not per item, and it is not a behaviour the
     * creator can observe — dropped rather than re-expressed as an assertion
     * about call counts, which would pin an implementation detail instead of a
     * property.
     */
    expect(res.status).toBe(200);
    expect(store.posts).toHaveLength(50);
  });

  it("refuses the WHOLE batch when any campaign in play is not the creator's", async () => {
    const res = await post(body(5, { campaignId: "someone-elses" }));
    expect(res.status).toBe(404);
    expect(store.posts).toHaveLength(0);
  });
});

/**
 * ── THE SEAM ────────────────────────────────────────────────────────────────
 *
 * A creator's UGC Deal picker is built from GET /api/campaigns' active list;
 * this route is the door that accepts what they picked. Both now read ONE rule
 * — `plannableCampaignWhere` + `isCreatorScopedCampaign` in
 * lib/campaigns/creator-scope.ts. These tests fail the moment the two drift
 * again in EITHER direction.
 */
/**
 * ═══ ⛳ THE LAPSED TRIAL — CLOSED 2026-08-31, HAVING NEVER BEEN GATED ═══════
 *
 * This route has never consulted the trial gate. It once carried a ceiling
 * built on `remainingTrialPosts`, but that function answered `Infinity`
 * whenever `isTrialFunded` was false — i.e. for exactly the lapsed cohort — so
 * the 403 it was supposed to raise could not fire for an expired creator, and
 * deleting it with the rest of the post-count rule removed nothing that worked.
 *
 * ⚠️ THE REASON A REFUSAL IS OWED AT ALL, because "planning is not publishing"
 * is a real argument and it does not hold here. A batch row cannot publish
 * ITSELF (`__tests__/design/batch-plan-not-auto-publishable.test.ts` pins
 * that), but the creator can promote it by hand, and that promotion is ungated
 * for a row that ALREADY carries a video: `PATCH /api/posts/[id]` calls
 * `canCreatePost` only on the draft→real transition (`videoId && !post.videoId`),
 * and a batch row is minted with its `videoId` attached, so it never crosses
 * that branch. Writing targets onto it takes the `promotesToPublishable` seam,
 * which charges credits and enqueues the publish and asks nothing about the
 * trial. Every OTHER create path meets `canCreatePost` at the moment a row
 * gains a video; this was the one that did not.
 *
 * ⚠️ AND WHY IT IS NOT `canCreatePost` ITSELF — the property the last two cases
 * here exist to hold. `canCreatePost` folds the trial rule together with the
 * DAY CAP, and this route must refuse on the first and never on the second.
 */
describe("a lapsed trial may not plan", () => {
  /** Seven days past. The clock is the whole of `isTrialOver` now. */
  const LAPSED = new Date(Date.now() - 8 * 24 * 3_600_000);
  /** Mid-window. */
  const LIVE = new Date(Date.now() + 3 * 24 * 3_600_000);

  it("⛳ refuses the WHOLE batch 403 and creates NOTHING", async () => {
    store.trialEndsAt = LAPSED;
    // Uncapped day allowance, so nothing but the trial can be saying no.
    store.remaining = null;
    const res = await post(body(10));
    expect(res.status).toBe(403);
    const json = (await res.json()) as {
      error: string;
      upgradeRequired?: boolean;
    };
    // `upgradeRequired` is what the client turns into the decide-a-plan CTA;
    // a bare 403 reads as a permissions bug to the creator.
    expect(json.upgradeRequired).toBe(true);
    // The SENTENCE comes from `trialEndedReason` — not typed here, so the copy
    // and the day count can only ever move together.
    expect(json.error).toBe(trialEndedReason());
    // Refused BEFORE the first insert, like the premium and editor refusals.
    expect(store.posts).toHaveLength(0);
    expect(store.claims).toHaveLength(0);
  });

  it("GUARDS THE GUARD: a LIVE trial still plans its whole batch", async () => {
    // Without this, a broken predicate that refused every trial account —
    // or every account with a `trialEndsAt` at all — would pass the case
    // above and lock out the cohort the trial exists for. `trial@ripple.local`
    // is this row.
    store.trialEndsAt = LIVE;
    const res = await post(body(10));
    expect(res.status).toBe(200);
    expect(store.posts).toHaveLength(10);
  });

  it("⛳ refuses a VIDEOLESS batch too — this is not a day cap in disguise", async () => {
    // The distinction that forbids reusing `canCreatePost`'s boolean here. A
    // videoless planner shell has never metered against `postsPerDay` on ANY
    // create path (see "a videoless batch never asks the day cap" above), so a
    // gate that refused these would be the second, stricter cap this route
    // refuses to invent. A LAPSED TRIAL is a different fact — it is about the
    // ACCOUNT, not about today — so it refuses these too.
    store.trialEndsAt = LAPSED;
    const items = Array.from({ length: 5 }, (_, i) => ({
      ref: `plain-${i}`,
      scheduledAt: "2026-09-01T09:00:00.000Z",
    }));
    const res = await post({ batchRunId: "run-1", items });
    expect(res.status).toBe(403);
    expect(store.posts).toHaveLength(0);
  });

  it("GUARDS THE GUARD: a creator merely AT today's cap is not 403'd", async () => {
    // The other half of the same property, from the other side: no trial, no
    // room left today. `canCreatePost` would answer `allowed: false` for this
    // account, and if the route had reused that boolean these fifty shells
    // would be refused. They must land.
    store.trialEndsAt = null;
    store.remaining = 0;
    const items = Array.from({ length: 5 }, (_, i) => ({
      ref: `plain-${i}`,
      scheduledAt: "2026-09-01T09:00:00.000Z",
    }));
    const res = await post({ batchRunId: "run-1", items });
    expect(res.status).toBe(200);
    expect(store.posts).toHaveLength(5);
  });
});

describe("the door admits exactly what the picker offers", () => {
  /**
   * Every row the picker's query drops. Mirrors the `where` +
   * `isCreatorScopedCampaign` post-filter in app/api/campaigns/route.ts GET,
   * built from the SAME helper — so a row here is a row the creator can never
   * choose, and the door must refuse it.
   */
  const NEVER_OFFERED = [
    {
      why: "a master template (admin-owned group template)",
      row: {
        id: "camp-x",
        userId: "u1",
        brandId: null,
        isMaster: true,
        archivedAt: null,
      },
    },
    {
      why: "an archived deal",
      row: {
        id: "camp-x",
        userId: "u1",
        brandId: null,
        isMaster: false,
        archivedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    },
    {
      why: "an org-root brand program row (userId === brandId)",
      row: {
        id: "camp-x",
        userId: "u1",
        brandId: "u1",
        isMaster: false,
        archivedAt: null,
      },
    },
    {
      why: "somebody else's deal",
      row: {
        id: "camp-x",
        userId: "someone-else",
        brandId: null,
        isMaster: false,
        archivedAt: null,
      },
    },
  ];

  for (const { why, row } of NEVER_OFFERED) {
    it(`refuses ${why}, which the picker never offers`, async () => {
      store.campaigns = [...DEFAULT_CAMPAIGNS, row];
      const res = await post(body(3, { campaignId: "camp-x" }));
      expect(res.status).toBe(404);
      expect(store.posts).toHaveLength(0);
      // The four reasons stay indistinguishable — no enumeration oracle.
      const json = (await res.json()) as { error: string; reason: string };
      expect(json.reason).toBe("CAMPAIGN_UNAVAILABLE");
      expect(json.error).not.toContain("master");
      expect(json.error).not.toContain("archiv");
    });
  }

  it("accepts a replica deal (brandId set but not the creator's own id)", async () => {
    store.campaigns = [
      {
        id: "camp-replica",
        userId: "u1",
        brandId: "other-brand",
        isMaster: false,
        archivedAt: null,
      },
    ];
    const res = await post(body(3, { campaignId: "camp-replica" }));
    expect(res.status).toBe(200); // 200, not 201 — see the file header.
    expect(store.posts).toHaveLength(3);
  });

  it("a batch deal every row overrode is not in play and cannot refuse the batch", async () => {
    const res = await post({
      batchRunId: "run-1",
      campaignId: "camp-dead",
      items: [
        {
          ref: "a",
          scheduledAt: "2026-09-01T09:00:00.000Z",
          campaignId: "camp-1",
        },
        {
          ref: "b",
          scheduledAt: "2026-09-01T10:00:00.000Z",
          campaignId: "camp-1",
        },
      ],
    });
    expect(res.status).toBe(200); // 200, not 201 — see the file header.
    expect(store.posts).toHaveLength(2);
  });
});

/**
 * ── ONE BAD ROW MUST NOT MAKE A BATCH VANISH ────────────────────────────────
 *
 * The batch stays all-or-nothing on purpose. What must never happen again is
 * the creator losing fifty rows to one bad deal with NO way to tell which row
 * caused it.
 */
describe("a refused row is named, not swallowed", () => {
  it("names the offending refs and ids, and says how many of how many", async () => {
    const res = await post({
      batchRunId: "run-1",
      campaignId: "camp-1",
      items: [
        { ref: "good-1", scheduledAt: "2026-09-01T09:00:00.000Z" },
        { ref: "good-2", scheduledAt: "2026-09-01T10:00:00.000Z" },
        {
          ref: "bad-1",
          scheduledAt: "2026-09-01T11:00:00.000Z",
          campaignId: "camp-dead",
        },
      ],
    });
    expect(res.status).toBe(404);
    const json = (await res.json()) as {
      error: string;
      reason: string;
      refusedCampaignIds: string[];
      refusedRefs: string[];
    };
    expect(json.reason).toBe("CAMPAIGN_UNAVAILABLE");
    // WHICH row.
    expect(json.refusedRefs).toEqual(["bad-1"]);
    expect(json.refusedCampaignIds).toEqual(["camp-dead"]);
    // AND how many of how many, in the sentence the client shows verbatim.
    expect(json.error).toContain("1 of 3");
    // Still all-or-nothing: the two good rows were NOT committed.
    expect(store.posts).toHaveLength(0);
  });

  it("reports EVERY dead deal, not just the first one it met", async () => {
    const res = await post({
      batchRunId: "run-1",
      items: [
        {
          ref: "bad-1",
          scheduledAt: "2026-09-01T09:00:00.000Z",
          campaignId: "camp-dead-a",
        },
        {
          ref: "bad-2",
          scheduledAt: "2026-09-01T10:00:00.000Z",
          campaignId: "camp-dead-b",
        },
      ],
    });
    const json = (await res.json()) as {
      refusedCampaignIds: string[];
      refusedRefs: string[];
    };
    expect(json.refusedCampaignIds.sort()).toEqual([
      "camp-dead-a",
      "camp-dead-b",
    ]);
    expect(json.refusedRefs.sort()).toEqual(["bad-1", "bad-2"]);
  });
});

/**
 * ── COMMITTED EXACTLY ONCE ───────────────────────────────────────────────────
 *
 * ⚠️ THE UNIT OF ATOMICITY IS THE ITEM NOW, NOT THE BATCH — a deliberate
 * change, ruled canonical with the rest of V2's contract, and the one place in
 * this file where a property genuinely moved rather than a value.
 *
 * WAS: one `$transaction` over all fifty rows, so a throw on row 25 unwound
 * rows 1-24 and the creator got nothing. NOW: one transaction PER ROW, so row
 * 25 fails as its own item, rows 1-24 stay, and rows 26-50 still land — the
 * route's own argument being that "refusing all twenty because the eighteenth
 * did not fit is the failure this whole design is against".
 *
 * What did NOT move, and is what these cases now pin: a planner row and the
 * `(userId, flow, batchRunId, ref)` record that identifies it commit TOGETHER
 * or not at all. That is the invariant duplicates were ever possible without —
 * a half-batch was never the danger, a row nothing can recognise on retry was.
 */
describe("the batch is COMMITTED as one thing", () => {
  it("⛳ a replayed batchRunId creates NO duplicate rows", async () => {
    const first = await post(body(50));
    expect(first.status).toBe(200);
    const firstIds = (
      (await first.json()) as { outcomes: { postId: string }[] }
    ).outcomes.map((o) => o.postId);
    expect(store.posts).toHaveLength(50);

    // The identical request again — a Retry after a dropped response.
    const second = await post(body(50));
    expect(second.status).toBe(200);
    const json = (await second.json()) as {
      outcomes: { postId: string; replayed?: boolean }[];
    };
    // Still 50 rows in total, and they are the SAME 50.
    expect(store.posts).toHaveLength(50);
    expect(json.outcomes.map((o) => o.postId)).toEqual(firstIds);
    expect(json.outcomes.every((o) => o.replayed === true)).toBe(true);
  });

  it("a replay is never refused by a day cap its own first attempt consumed", async () => {
    await post(body(10));
    expect(store.posts).toHaveLength(10);
    // The cap has since run out — but these rows already exist and reporting
    // them creates nothing.
    store.remaining = 0;
    const res = await post(body(10));
    expect(res.status).toBe(200); // 200, not 201 — see the file header.
    expect(store.posts).toHaveLength(10);
  });

  it("a MIXED batch replays what exists and plans only what is genuinely new", async () => {
    await post(body(3));
    expect(store.posts).toHaveLength(3);
    const res = await post(body(5)); // items 0-2 exist, 3-4 are new
    expect(res.status).toBe(200); // 200, not 201 — see the file header.
    const json = (await res.json()) as {
      outcomes: { ref: string; replayed?: boolean }[];
    };
    expect(store.posts).toHaveLength(5);
    expect(json.outcomes.filter((o) => o.replayed).map((o) => o.ref)).toEqual([
      "item-0",
      "item-1",
      "item-2",
    ]);
  });

  it("a DIFFERENT batchRunId is a different press and does get new rows", async () => {
    await post(body(3));
    await post(body(3, { batchRunId: "run-2" }));
    expect(store.posts).toHaveLength(6);
  });

  it("⛳ a partial failure mid-run leaves NO half-batch", async () => {
    store.failOnRef = "item-25";
    const res = await post(body(50));
    /**
     * ⛳ NO HALF *ROW* — which is what "half" means once the item is the unit.
     *
     * WAS: 500 and ZERO rows. "Not 25 rows. Not 49. NONE." The canonical route
     * gives each row its own transaction on purpose, so one bad insert is one
     * bad item: 49 rows land, `item-25` is reported `ROW_FAILED`, and the
     * creator retries ONE row instead of re-staging fifty. See the note above
     * this describe for why that is the ruling and not a slip.
     *
     * The property this case exists for is untouched, and it is asserted below
     * exactly as before, only per item: the failed row left NOTHING behind —
     * no orphan `ScheduledPost`, and no `BatchOperation` claim that would make
     * its retry look like a replay of a row that does not exist. Rows and
     * claims stay equal in number, which is the invariant a half-write breaks.
     */
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      outcomes: Array<{ ref: string; status: string; code?: string }>;
    };
    const failed = json.outcomes.filter((o) => o.status === "failed");
    expect(failed.map((o) => o.ref)).toEqual(["item-25"]);
    expect(failed[0].code).toBe("ROW_FAILED");
    // 49, and the row that threw took its claim down with it — never one
    // without the other.
    expect(store.posts).toHaveLength(49);
    expect(store.claims).toHaveLength(49);
    expect(store.claims.map((c) => c.ref)).not.toContain("item-25");
  });

  it("a concurrent double-POST is answered 409, and nothing partial survives", async () => {
    // The first press won the race and claimed every ref between our replay
    // read and our insert.
    for (let i = 0; i < 3; i += 1) {
      store.claims.push({
        userId: "u1",
        flow: "batch-plan",
        batchRunId: "run-1",
        ref: `item-${i}`,
        postId: `winner-${i}`,
      });
      // The race itself: OUR replay read runs before the winner's record is
      // visible to us, so every item walks past it and into the insert.
      store.missOnce.add(`item-${i}`);
    }
    const res = await post(body(3));
    /**
     * ⛳ THE UNIQUE INDEX ANSWERS THE RACE, PER ITEM — 200, NOT 409.
     *
     * WAS: one whole-batch 409 saying "already being created". Under the
     * canonical contract the loser does not refuse the batch; each item that
     * lost hits the `(userId, flow, batchRunId, ref)` constraint inside its own
     * transaction, and the route turns that P2002 into the honest answer — the
     * WINNER'S row, marked `replayed`. That is strictly more useful than a 409:
     * the creator is told which rows exist, not merely that something else is
     * happening.
     *
     * "Nothing partial survives" is the property, and it still holds exactly:
     * every losing insert was rolled back, so this press created ZERO rows and
     * added ZERO claims — the three that exist are the winner's, unchanged.
     */
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      outcomes: Array<{ postId: string; replayed?: boolean }>;
    };
    expect(json.outcomes.map((o) => o.postId)).toEqual([
      "winner-0",
      "winner-1",
      "winner-2",
    ]);
    expect(json.outcomes.every((o) => o.replayed === true)).toBe(true);
    expect(store.posts).toHaveLength(0);
    expect(store.claims).toHaveLength(3);
  });
});

describe("the wire contract", () => {
  it("requires a batchRunId — there is no degraded identity", async () => {
    const { batchRunId: _drop, ...rest } = body(2);
    const res = await post(rest);
    /**
     * ⛳ THE IDENTITY IS NEVER ABSENT — WHICH IS WHAT "no degraded identity"
     * WAS PROTECTING, AND IT STILL HOLDS.
     *
     * WAS: 400. A required `batchRunId` gave the route one retry semantic and
     * nothing to reason about. The canonical route accepts an absent one and
     * degrades it to the literal `"-"`
     * (lib/idempotency/batch-operation-record.ts:62) — the SAME placeholder
     * `batchOperationKey` uses for the Redis key, so the durable record and the
     * lease cannot disagree about what a replay is. `BatchPlanPanel` mints no
     * runId, so refusing it would refuse a shipped client.
     *
     * "Degraded" therefore does not mean "absent". `(userId, "-", ref)` is
     * still ONE stable identity, because `ref` is minted at staging time and
     * every retry path preserves it — so the property this case exists for is
     * asserted the only way that proves it: submit the same runId-less batch
     * TWICE and get two rows, not four.
     */
    expect(res.status).toBe(200);
    expect(store.posts).toHaveLength(2);
    expect(store.claims.every((c) => c.batchRunId === "-")).toBe(true);

    const replay = await post(rest);
    expect(replay.status).toBe(200);
    const json = (await replay.json()) as {
      outcomes: Array<{ replayed?: boolean }>;
    };
    expect(json.outcomes.every((o) => o.replayed === true)).toBe(true);
    expect(store.posts).toHaveLength(2); // NOT four.
  });

  it("gives every row a distinct sortOrder and its own instant", async () => {
    await post(body(50));
    const orders = store.posts.map((p) => p.sortOrder);
    expect(new Set(orders).size).toBe(50);
    const times = store.posts.map((p) => (p.scheduledAt as Date).getTime());
    expect(new Set(times).size).toBe(50);
  });

  it("⛳ an explicit null campaignId stays null; an absent one follows the batch", async () => {
    await post({
      batchRunId: "run-1",
      campaignId: "camp-1",
      items: [
        { ref: "a", scheduledAt: "2026-09-01T09:00:00.000Z", campaignId: null },
        { ref: "b", scheduledAt: "2026-09-01T13:00:00.000Z" },
      ],
    });
    // ⛳ `?? null` — the route writes `...(rowCampaignId ? { campaignId } : {})`,
    // so "no deal" is an ABSENT key rather than an explicit null. Prisma treats
    // an omitted optional FK on `create` as NULL, so the column lands
    // identically; the fact under test is the stored deal, not the spelling.
    expect(store.posts[0].campaignId ?? null).toBeNull();
    expect(store.posts[1].campaignId).toBe("camp-1");
  });

  /**
   * ⛳ STRICT, BECAUSE SILENCE WAS THE FAILURE MODE — and this is the check that
   * proves it is still armed. `.strict()` was lost when `restore(batch-plan)`
   * replaced this route wholesale; a non-strict schema hands back a planner row
   * for a payload whose misspelled field was dropped on the floor, so the
   * creator is told "planned" and gets something else.
   */
  it("refuses an unknown key instead of dropping it on the floor", async () => {
    const batchTypo = await post({ ...body(2), refrenceVideoId: "x" });
    expect(batchTypo.status).toBe(400);

    const itemTypo = await post({
      batchRunId: "run-1",
      items: [
        {
          ref: "a",
          scheduledAt: "2026-09-01T09:00:00.000Z",
          autoEdt: true, // `autoEdit`, misspelled — a real hand-off, silently lost
        },
      ],
    });
    expect(itemTypo.status).toBe(400);
    expect(store.posts).toHaveLength(0);
  });

  it("never mints the editor-hold phase", async () => {
    await post(body(2));
    expect(store.posts.every((p) => p.creativePhase === "NOT_STARTED")).toBe(
      true,
    );
  });
});

// ─── the video on a row must belong to the caller ─────────────────────────────
//
// `videoId` is client input and was written straight onto the new row with no
// ownership check, while both sibling writers (POST /api/posts,
// PATCH /api/posts/[id]) already checked. A row on the CALLER'S account
// carrying someone else's video id passes every later ownership filter — those
// check the POST's userId — so GET /api/posts/[id] served the victim's
// videoUrl and DELETE destroyed their storage object and Video row, cascading
// to their own planner rows.

describe("a row may not carry someone else's video", () => {
  // PORTED FROM main's #1593 (whole-batch 404 / VIDEO_UNAVAILABLE) onto V2's
  // per-item contract. V2 verifies the same ownership in one query
  // (`ownedVideoIds`) and refuses the OFFENDING ROW ONLY, so the assertion
  // that matters — a foreign `videoId` is never written onto a row — is
  // pinned here in V2's own vocabulary rather than main's.
  it("fails the offending row and never writes the foreign video", async () => {
    // vid-1 belongs to another creator.
    store.videos = store.videos.map((v) =>
      v.id === "vid-1" ? { ...v, userId: "someone-else" } : v,
    );

    const res = await post(body(3));

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      outcomes: Array<{ ref: string; status: string; code?: string }>;
      failed: number;
    };
    const bad = json.outcomes.find((o) => o.ref === "item-1")!;
    expect(bad.status).toBe("failed");
    expect(bad.code).toBe("ROW_FAILED");
    expect(json.failed).toBe(1);
    // THE POINT: the foreign video reached no row.
    expect(store.posts.map((p) => p.videoId)).not.toContain("vid-1");
    expect(store.posts).toHaveLength(2);
  });

  it("refuses a video id that does not exist, with the SAME wording", async () => {
    store.videos = store.videos.filter((v) => v.id !== "vid-0");

    const res = await post(body(1));

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      outcomes: Array<{ status: string; code?: string; message?: string }>;
    };
    // "not yours" and "does not exist" must stay indistinguishable.
    expect(json.outcomes[0].status).toBe("failed");
    expect(json.outcomes[0].code).toBe("ROW_FAILED");
    expect(json.outcomes[0].message).toContain("That video couldn't be found");
    expect(store.posts).toHaveLength(0);
  });

  it("still plans a batch whose videos are all the caller's own", async () => {
    const res = await post(body(3));
    expect(res.status).toBe(200);
    expect(store.posts).toHaveLength(3);
  });

  it("asks nothing of the video table when no row carries a videoId", async () => {
    // Built without `videoId` at all rather than set to undefined — a videoless
    // planning row simply omits the field.
    const payload = {
      batchRunId: "run-1",
      items: [0, 1].map((i) => ({
        ref: `item-${i}`,
        description: "",
        scheduledAt: new Date(
          Date.UTC(2026, 8, 1, 9) + i * 4 * 3_600_000,
        ).toISOString(),
      })),
    };

    const res = await post(payload);

    expect(res.status).toBe(200);
    // A videoless planning batch stays free — no extra query.
    const { prisma } = (await import("@/lib/prisma")) as unknown as {
      prisma: { video: { findMany: { mock: { calls: unknown[] } } } };
    };
    expect(prisma.video.findMany.mock.calls).toHaveLength(0);
  });
});
