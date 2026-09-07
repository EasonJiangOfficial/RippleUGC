/**
 * `POST /api/posts/batch-plan` with `{ proposalId }` — THE CONFIRM DOOR.
 *
 * The button that turns a stored Ask-agent proposal into real planner rows. The
 * two properties this file exists for, both reproduced RED before the door was
 * built:
 *
 *   ① A SECOND CONFIRM MINTS NOTHING. Not "usually nothing" — nothing, even
 *      when the second click carries a SHORTER exclude list. That case is the
 *      one the per-item `(userId, flow, batchRunId, ref)` record CANNOT catch:
 *      a ref excluded the first time has no record, so without the
 *      `"applied"` replay the second click mints it. Verified by removing that
 *      replay and watching a second row appear.
 *
 *   ② AN EXPIRED PROPOSAL PLANS NOTHING AND SAYS SO. 410, one plain sentence,
 *      never a partial apply, and never rebuilt from anything the client sent —
 *      the client can only send an id.
 *
 * ⚠️ THE REAL `lib/inspiration/ask-proposal.ts` RUNS HERE, against an in-memory
 * Redis that honours `SET … NX`. Stubbing the store would stub out the pre-write
 * claim, which is the entire double-confirm mechanism.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({ rows: [] as any[], seq: 0 }));
const kv = vi.hoisted(() => new Map<string, string>());
const batchOps = vi.hoisted(
  () => ({ current: null as unknown as FakeBatchOperationDelegate }),
);
/** Flipped per test to prove the CLICK-TIME re-authorisation actually runs. */
const gates = vi.hoisted(() => ({
  softwareFeature: null as null | { status: number },
  impersonating: false,
  remainingToday: 100,
  linkedAccounts: 1,
}));
const linkMock = vi.hoisted(() => vi.fn(async () => ({ id: "post" })));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 19, retryAfterSec: 0 }),
  // `SET … NX` must answer null when the key exists — that single behaviour is
  // what makes `claimAskProposal` a claim rather than a suggestion.
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
    eval: async (_s: string, _n: number, k: string, expected: string) => {
      if (kv.get(k) !== expected) return 0;
      kv.delete(k);
      return 1;
    },
  }),
}));
vi.mock("@/lib/plan", async () => {
  const { NextResponse } = await import("next/server");
  return {
    EFFECTIVE_PLAN_SELECT: {},
    effectivePlan: () => "PRO",
    remainingPostsToday: async () => ({
      limit: 100,
      usedToday: 100 - gates.remainingToday,
      remaining: gates.remainingToday,
    }),
    remainingTrialPosts: async () => ({ limit: Infinity, used: 0, remaining: Infinity }),
    trialPostBudgetSpentReason: () => "spent",
    trialPostBudgetExtraReason: () => "extra",
    requireSoftwareFeatureUser: async () =>
      gates.softwareFeature
        ? {
            userId: null,
            error: NextResponse.json({ error: "gated" }, gates.softwareFeature),
          }
        : { userId: "creator-1", error: null },
  };
});
vi.mock("@/lib/admin/impersonation", async () => {
  const { NextResponse } = await import("next/server");
  return {
    guardAdminImpersonation: async () =>
      gates.impersonating
        ? NextResponse.json({ error: "impersonating" }, { status: 403 })
        : null,
  };
});
vi.mock("@/lib/posts/reference-video", () => ({
  linkReferenceVideo: (...a: unknown[]) => linkMock(...(a as [])),
}));
vi.mock("@/lib/scheduling/create", () => ({
  createScheduledPostRow: async (_intent: unknown, thunk: () => Promise<unknown>) =>
    thunk(),
}));
vi.mock("@/lib/prisma", async () => {
  const { createFakeBatchOperationDelegate } = await import(
    "@/lib/idempotency/__tests__/fake-batch-operation"
  );
  batchOps.current = createFakeBatchOperationDelegate();
  const prismaStub: Record<string, unknown> = {
    // ⛳ ONE `findMany` FOR THE WHOLE BATCH, not one `findFirst` per deal — the
    // door reads `plannableCampaignWhere` + `isCreatorScopedCampaign` now, the
    // same admission the creator's UGC Deal picker is built from. Empty = "no
    // such deal of yours", the default for every campaign id in this file.
    campaign: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    connectedAccount: { count: vi.fn(async () => gates.linkedAccounts) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO", brandId: null })) },
    video: { findMany: vi.fn(async () => []) },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `row-${++store.seq}`, ...data };
        store.rows.push(row);
        return row;
      }),
    },
    batchOperation: batchOps.current,
  };
  prismaStub.$transaction = async (fn: (tx: unknown) => unknown) => {
    const mark = store.rows.length;
    try {
      return await fn(prismaStub);
    } catch (err) {
      store.rows.length = mark;
      throw err;
    }
  };
  return { prisma: prismaStub };
});

const route = await import("@/app/api/posts/batch-plan/route");
// The REAL freeze predicate — see block ④. Pure instant arithmetic, no mocks.
const { boostedChangeFrozenFrom } = await import("@/lib/scheduling/destination");
const { createAskProposal } = await import("@/lib/inspiration/ask-proposal");
const { canRescheduleInline } = await import("@/lib/planner/inline-reschedule");

function confirmReq(body: Record<string, unknown>) {
  return new NextRequest("https://t/api/posts/batch-plan", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Three proposed videos, refs minted BY THE STORE as `${proposalId}:${i}`. */
async function proposeThree(): Promise<{ proposalId: string; refs: string[] }> {
  const created = await createAskProposal({
    userId: "creator-1",
    items: [0, 1, 2].map((i) => ({
      referenceType: "TREND_VIDEO" as const,
      referenceId: `trend-${i}`,
      postUrl: null,
      handle: `@c${i}`,
      thumbnailUrl: null,
      postedAt: null,
      hasScript: true,
    })),
  });
  if (!created.ok) throw new Error("proposal not stored");
  return {
    proposalId: created.proposalId,
    refs: [0, 1, 2].map((i) => `${created.proposalId}:${i}`),
  };
}

beforeEach(() => {
  store.rows.length = 0;
  store.seq = 0;
  kv.clear();
  batchOps.current.clear();
  gates.softwareFeature = null;
  gates.impersonating = false;
  gates.remainingToday = 100;
  gates.linkedAccounts = 1;
  linkMock.mockClear();
  linkMock.mockResolvedValue({ id: "post" } as never);
});

// ═══════════════════════════════════════════════════════════════════════════
// ① A SECOND CONFIRM MINTS NOTHING
// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ confirming twice plans the rows ONCE", () => {
  it("the identical second confirm creates nothing and replays the summary", async () => {
    const { proposalId } = await proposeThree();

    const first = await route.POST(confirmReq({ proposalId }));
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.createdPostIds).toEqual(["row-1", "row-2", "row-3"]);
    expect(store.rows).toHaveLength(3);

    const second = await route.POST(confirmReq({ proposalId }));
    const secondBody = await second.json();

    expect(second.status).toBe(200);
    expect(secondBody.applied).toBe(true);
    // The SAME ids, from the recording — not a fresh plan that happened to match.
    expect(secondBody.createdPostIds).toEqual(["row-1", "row-2", "row-3"]);
    expect(store.rows).toHaveLength(3);
  });

  /**
   * ⛳ THE DEFECT THIS FILE WAS WRITTEN FOR. A ref excluded on the first click
   * has NO `(userId, flow, batchRunId, ref)` record, so the per-item identity
   * cannot answer for it. Only the proposal-level `"applied"` replay can.
   */
  it("a second confirm with a SHORTER exclude list mints no previously-excluded row", async () => {
    const { proposalId, refs } = await proposeThree();

    await route.POST(confirmReq({ proposalId, exclude: [refs[2]] }));
    expect(store.rows).toHaveLength(2);

    // The creator (or a retry, or a second tab) clicks again without the tick.
    const second = await route.POST(confirmReq({ proposalId }));
    const body = await second.json();

    expect(store.rows).toHaveLength(2);
    expect(body.createdPostIds).toEqual(["row-1", "row-2"]);
    expect(body.skippedRefs).toEqual([refs[2]]);
  });

  it("two CONCURRENT confirms are one apply — the loser plans nothing", async () => {
    const { proposalId } = await proposeThree();

    const [a, b] = await Promise.all([
      route.POST(confirmReq({ proposalId })),
      route.POST(confirmReq({ proposalId })),
    ]);

    expect(store.rows).toHaveLength(3);
    // One winner (200), one loser — either the in-flight 409 or the replayed
    // summary, never a second set of rows.
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([200, 409]).toContain(statuses[1]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ② AN EXPIRED PROPOSAL PLANS NOTHING
// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ a stale confirm is refused, never partially applied", () => {
  it("410 with a plain sentence, and not one row", async () => {
    const { proposalId } = await proposeThree();
    kv.clear(); // the TTL elapsed (or Redis lost it, or it was never ours)

    const res = await route.POST(confirmReq({ proposalId }));
    const body = await res.json();

    expect(res.status).toBe(410);
    expect(body.error).toMatch(/expired/i);
    // A plain sentence: no code, no id, nothing that says WHICH failure it was.
    expect(body.code).toBeUndefined();
    expect(store.rows).toHaveLength(0);
    expect(linkMock).not.toHaveBeenCalled();
  });

  it("a proposal belonging to ANOTHER user reads exactly like an expired one", async () => {
    const other = await createAskProposal({
      userId: "creator-2",
      items: [
        {
          referenceType: "TREND_VIDEO" as const,
          referenceId: "trend-x",
          postUrl: null,
          handle: "@x",
          thumbnailUrl: null,
          postedAt: null,
          hasScript: false,
        },
      ],
    });
    if (!other.ok) throw new Error("proposal not stored");

    const res = await route.POST(confirmReq({ proposalId: other.proposalId }));

    expect(res.status).toBe(410);
    expect(store.rows).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE REST OF THE CONTRACT
// ═══════════════════════════════════════════════════════════════════════════

describe("`exclude` may only SHRINK the set", () => {
  it("a ref the store never minted is a 400 and plans nothing", async () => {
    const { proposalId } = await proposeThree();

    const res = await route.POST(
      confirmReq({ proposalId, exclude: ["not-a-ref-from-this-proposal"] }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("UNKNOWN_PROPOSAL_REF");
    expect(store.rows).toHaveLength(0);
    // ⛳ AND THE PROPOSAL IS NOT SPENT — a client mistake must not burn it.
    const retry = await route.POST(confirmReq({ proposalId }));
    expect(retry.status).toBe(200);
    expect(store.rows).toHaveLength(3);
  });

  it("excluding everything is refused rather than confirmed as an empty apply", async () => {
    const { proposalId, refs } = await proposeThree();

    const res = await route.POST(confirmReq({ proposalId, exclude: refs }));

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("EMPTY_CONFIRM");
    expect(store.rows).toHaveLength(0);
  });
});

describe("re-authorised at CLICK time, not at proposal time", () => {
  it("a plan that lapsed since the proposal was made refuses the confirm", async () => {
    const { proposalId } = await proposeThree();
    gates.softwareFeature = { status: 403 };

    const res = await route.POST(confirmReq({ proposalId }));

    expect(res.status).toBe(403);
    expect(store.rows).toHaveLength(0);
    // Not spent either — re-subscribing inside the hour must still work.
    gates.softwareFeature = null;
    expect((await route.POST(confirmReq({ proposalId }))).status).toBe(200);
  });

  /**
   * ⛳ THE UNTESTED AUTHORISATION PATH. Campaign ownership on the confirm
   * branch is inherited from the shared body — `expandProposalItems` stamps
   * `campaignId: proposal.campaignId` and the loop then re-runs the same
   * `plannableCampaignWhere` admission read the manual batch uses. Every
   * proposal in this file until now carried a NULL campaign, so that check
   * never executed here and the inheritance was assumed rather than proven.
   *
   * It matters because the deal is chosen by the AGENT, up to an hour earlier,
   * from a name the model wrote. The worker matches that name against the
   * caller's own deals before storing it — but the door must not depend on
   * that having been done, and must refuse the WHOLE confirm rather than
   * planning the rows unattached.
   */
  it("a proposal naming a campaign the caller does not own is refused whole", async () => {
    const created = await createAskProposal({
      userId: "creator-1",
      campaignId: "camp-not-mine",
      items: [
        {
          referenceType: "TREND_VIDEO" as const,
          referenceId: "trend-0",
          postUrl: null,
          handle: "@c0",
          thumbnailUrl: null,
          postedAt: null,
          hasScript: true,
        },
      ],
    });
    if (!created.ok) throw new Error("proposal not stored");

    // The ownership read answers "no such campaign of yours" — the default
    // stub for every campaign id in this file.
    const res = await route.POST(confirmReq({ proposalId: created.proposalId }));

    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; reason: string };
    // The refusal names the reason and stays the SAME neutral sentence for
    // "not yours", "archived", "master template" and "org-root" alike.
    expect(body.reason).toBe("CAMPAIGN_UNAVAILABLE");
    expect(body.error).toMatch(/isn't available any more/i);
    // Not one row, and no reference link attempted.
    expect(store.rows).toHaveLength(0);
    expect(linkMock).not.toHaveBeenCalled();
  });

  it("an admin logged in AS the creator cannot press their confirm button", async () => {
    const { proposalId } = await proposeThree();
    gates.impersonating = true;

    const res = await route.POST(confirmReq({ proposalId }));

    expect(res.status).toBe(403);
    expect(store.rows).toHaveLength(0);
  });

  it("the linked-accounts gate still refuses every item", async () => {
    const { proposalId } = await proposeThree();
    gates.linkedAccounts = 0;

    const body = await (await route.POST(confirmReq({ proposalId }))).json();

    expect(store.rows).toHaveLength(0);
    expect(body.createdPostIds).toEqual([]);
    expect(body.outcomes.every((o: any) => o.code === "REFUSED")).toBe(true);
  });
});

describe("the reference video is attached AFTER the row commits", () => {
  it("each planned row is linked to its source row, by id and corpus", async () => {
    const { proposalId } = await proposeThree();

    await route.POST(confirmReq({ proposalId }));

    expect(linkMock).toHaveBeenCalledTimes(3);
    expect(linkMock).toHaveBeenNthCalledWith(
      1,
      "row-1",
      "TREND_VIDEO",
      "trend-0",
      "creator-1",
    );
  });

  it("a link that FAILS leaves the row planned and NOT retryable", async () => {
    const { proposalId } = await proposeThree();
    linkMock.mockRejectedValueOnce(new Error("source row vanished"));

    const body = await (await route.POST(confirmReq({ proposalId }))).json();

    // The row is committed — re-running it would mint a second one.
    expect(store.rows).toHaveLength(3);
    expect(body.createdPostIds).toHaveLength(3);
    expect(body.outcomes[0]).toMatchObject({ status: "planned", postId: "row-1" });
    expect(body.outcomes[0].referenceFailure).toEqual(expect.any(String));
    expect(body.retryable).toEqual([]);
  });
});

/**
 * ⚠️ THE FINDING, PINNED. `countPostsCreatedToday` counts only rows whose
 * `videoId` is not null, and an inspiration video is not a `Video` — so these
 * rows are invisible to `postsPerDay` and the day cap CANNOT bound this door.
 * `MAX_ASK_PROPOSAL_ROWS` is the only volume bound on the agent path.
 *
 * This test asserts the behaviour that follows, so that anyone who later adds a
 * cap here has to come and change it deliberately.
 */
describe("⚠️ the day cap does not bound the agent path", () => {
  it("a creator with ZERO daily allowance left still plans the whole proposal", async () => {
    const { proposalId } = await proposeThree();
    gates.remainingToday = 0;

    const body = await (await route.POST(confirmReq({ proposalId }))).json();

    expect(store.rows).toHaveLength(3);
    expect(body.createdPostIds).toHaveLength(3);
    expect(body.outcomes.some((o: any) => o.code === "DAY_CAP_REACHED")).toBe(false);
  });
});

describe("the plain batch path is untouched", () => {
  it("a body with no proposalId never reads the store and never re-gates", async () => {
    gates.softwareFeature = { status: 403 }; // would refuse a confirm outright
    const res = await route.POST(
      confirmReq({
        items: [
          { ref: "r1", scheduledAt: new Date(Date.now() + 3_600_000).toISOString() },
        ],
      }),
    );

    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ③ THE SCHEDULE THE AGENT ASKED FOR IS THE SCHEDULE THAT IS WRITTEN
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Both cases below were reproduced RED before `expandProposalItems` grew a
 * schedule: the door hardcoded `now + 1h` spread by
 * `DEFAULT_BATCH_INTERVAL_HOURS`, so a supplied `startDate` landed the rows
 * TODAY and a supplied `perDay` changed nothing at all.
 *
 * ⛳ THEY ASSERT ET WALL-CLOCK DATES, NOT UTC ONES. A row's `scheduledAt` is a
 * UTC instant; the thing that must be true is which `America/New_York`
 * CALENDAR DAY it falls on, because that is the day the creator was told. In
 * August 09:00 ET is 13:00 UTC, so a UTC reading of these instants agrees by
 * luck — the 21:00 ET slot (01:00 UTC the NEXT day) is where a UTC reading
 * breaks, and the `perDay` case below crosses it.
 */
const ET = "America/New_York";

/** The `YYYY-MM-DD` an instant falls on in ET. */
function etDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ET,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

/** N proposed videos carrying a stored schedule. */
async function proposeScheduled(
  count: number,
  schedule: { startDate: string; perDay: number },
): Promise<string> {
  const created = await createAskProposal({
    userId: "creator-1",
    schedule,
    items: Array.from({ length: count }, (_, i) => ({
      referenceType: "TREND_VIDEO" as const,
      referenceId: `trend-${i}`,
      postUrl: null,
      handle: `@c${i}`,
      thumbnailUrl: null,
      postedAt: null,
      hasScript: true,
    })),
  });
  if (!created.ok) throw new Error("proposal not stored");
  return created.proposalId;
}

/** A date far enough out that no test clock drift can make it "today". */
function futureDate(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

describe("⛳ a stored startDate is the day the rows land on", () => {
  it("RED WITHOUT THE FIX: rows start on the stored date, not an hour from now", async () => {
    const startDate = futureDate(30);
    const proposalId = await proposeScheduled(1, { startDate, perDay: 1 });

    await route.POST(confirmReq({ proposalId }));

    expect(store.rows).toHaveLength(1);
    // Hardcoded `now + 1h` put this on TODAY. It must be on the asked-for day.
    expect(etDay(store.rows[0].scheduledAt.toISOString())).toBe(startDate);
  });
});

describe("⛳ a stored perDay is the number of rows per day", () => {
  it("RED WITHOUT THE FIX: 6 rows at 3/day occupy exactly 3 days", async () => {
    const startDate = futureDate(30);
    const proposalId = await proposeScheduled(6, { startDate, perDay: 3 });

    await route.POST(confirmReq({ proposalId }));

    expect(store.rows).toHaveLength(6);
    const days = store.rows.map((r: any) => etDay(r.scheduledAt.toISOString()));
    // 4h spacing from now+1h spread 6 rows over ~20 hours — one or two days,
    // and never these three. 3 per day means day 0, day 0, day 0, day 1, ...
    expect(days).toEqual([
      startDate,
      startDate,
      startDate,
      futureDate(31),
      futureDate(31),
      futureDate(31),
    ]);
  });

  it("rows are strictly increasing, so a re-render cannot reshuffle them", async () => {
    const proposalId = await proposeScheduled(6, {
      startDate: futureDate(30),
      perDay: 3,
    });

    await route.POST(confirmReq({ proposalId }));

    const times = store.rows.map((r: any) => r.scheduledAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(6);
  });

  it("a proposal with NO schedule keeps the old now+1h behaviour", async () => {
    const { proposalId } = await proposeThree();

    await route.POST(confirmReq({ proposalId }));

    const first = store.rows[0].scheduledAt.getTime();
    expect(first).toBeGreaterThan(Date.now() + 3_000_000);
    expect(first).toBeLessThan(Date.now() + 4_200_000);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ④ THE BOOSTED CHANGE FREEZE — VERIFIED, NOT ASSUMED
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ⚠️ THESE ROWS *CAN* BE BOOSTED, AND THE FIRST TEST BELOW PINS WHY IT MATTERS.
 *
 * The tempting assumption is "agent rows are never on the partner rail, so the
 * freeze cannot bite". That is FALSE. The row write stamps the rail FROM THE
 * CAMPAIGN, not from the request:
 *
 *   `premiumRail: Boolean(rowCampaignId && campaignBoostedById.get(rowCampaignId))`
 *
 * and `executeProposeTool` matches the model's `campaignName` against every
 * non-archived deal the caller owns, with no fulfilment filter. So a creator
 * who says "add these to my Phrasly deal" and whose Phrasly deal is BOOSTED
 * gets `premiumRail: true` rows.
 *
 * `boostedChangeFrozenFrom` then freezes any such row less than
 * `BOOSTED_CHANGE_FREEZE_MS` (3h) from now — meaning the creator cannot change
 * or cancel the time on a row that was born moments ago.
 *
 * ⛔ THAT IS A PRE-EXISTING DEFECT ON THE FALLBACK PATH, reproduced here rather
 * than fixed: `now + 1h` is inside a 3h window by construction, so every
 * boosted-deal proposal has ALWAYS confirmed into instantly-frozen rows. The
 * stored-schedule path does not have it — the earliest instant a stored
 * schedule can name is 09:00 ET tomorrow — and these two tests keep the
 * difference visible so the fallback is fixed deliberately, not discovered
 * again.
 */
describe("⚠️ the 3-hour boosted change freeze", () => {
  it("a SCHEDULED proposal's rows are outside the freeze window", async () => {
    const proposalId = await proposeScheduled(6, {
      startDate: futureDate(30),
      perDay: 3,
    });

    await route.POST(confirmReq({ proposalId }));

    // The real function, against the instants the door really wrote, asked the
    // hostile question: WOULD these be frozen if the deal were boosted?
    for (const row of store.rows) {
      expect(
        boostedChangeFrozenFrom({ premiumRail: true, scheduledAt: row.scheduledAt }),
      ).toBeNull();
    }
  });

  it("⛔ REPRODUCES: the now+1h fallback lands INSIDE the freeze window", async () => {
    const { proposalId } = await proposeThree();

    await route.POST(confirmReq({ proposalId }));

    // 1 hour < 3 hours. On a boosted deal the creator could not re-time or
    // cancel the very first row the moment it appeared.
    expect(
      boostedChangeFrozenFrom({
        premiumRail: true,
        scheduledAt: store.rows[0].scheduledAt,
      }),
    ).not.toBeNull();

    // ⛳ It does NOT bite today, because these rows are stamped from the
    // campaign and this proposal carries none — which is the ONLY thing
    // standing between the case above and a real creator.
    expect(store.rows[0].premiumRail).toBe(false);
    expect(
      boostedChangeFrozenFrom({
        premiumRail: store.rows[0].premiumRail,
        scheduledAt: store.rows[0].scheduledAt,
      }),
    ).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑤ THE PHASE THE AGENT ASKED FOR IS THE PHASE (AND STATUS) THAT IS WRITTEN
// ═══════════════════════════════════════════════════════════════════════════

async function proposePhased(
  phase: "NOT_STARTED" | "FILMING" | "EDITING" | "FEEDBACK" | "ERROR" | "POSTED" | undefined,
): Promise<string> {
  const created = await createAskProposal({
    userId: "creator-1",
    ...(phase ? { phase } : {}),
    items: [
      {
        referenceType: "TREND_VIDEO" as const,
        referenceId: "trend-0",
        postUrl: null,
        handle: "@c0",
        thumbnailUrl: null,
        postedAt: null,
        hasScript: true,
      },
    ],
  });
  if (!created.ok) throw new Error("proposal not stored");
  return created.proposalId;
}

describe("⛳ POSTED is a status decision, not a label", () => {
  it("a POSTED proposal is born PUBLISHED, so the pipeline cannot pick it up", async () => {
    const proposalId = await proposePhased("POSTED");

    const res = await route.POST(confirmReq({ proposalId }));
    expect(res.status).toBe(200);

    expect(store.rows).toHaveLength(1);
    // ⛔ THE LOAD-BEARING ASSERTION. The pill can say Posted while the row
    // stays SCHEDULED; that is the double-post. Status must move too.
    expect(store.rows[0].status).toBe("PUBLISHED");
    expect(store.rows[0].creativePhase).toBe("POSTED");
    expect(canRescheduleInline({ status: store.rows[0].status })).toBe(false);
  });
});

describe("⛳ ERROR is a label only", () => {
  it("leaves status SCHEDULED, so the row stays editable", async () => {
    const proposalId = await proposePhased("ERROR");

    expect((await route.POST(confirmReq({ proposalId }))).status).toBe(200);

    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].creativePhase).toBe("ERROR");
    expect(store.rows[0].status).toBe("SCHEDULED");
    expect(canRescheduleInline({ status: store.rows[0].status })).toBe(true);
  });
});

describe("⛳ absent phase is the column default", () => {
  it("a proposal with no phase lands NOT_STARTED / SCHEDULED", async () => {
    const { proposalId } = await proposeThree();

    await route.POST(confirmReq({ proposalId }));

    expect(store.rows).toHaveLength(3);
    for (const row of store.rows) {
      expect(row.creativePhase).toBe("NOT_STARTED");
      expect(row.status).toBe("SCHEDULED");
    }
  });

  it("a Redis blob minted before the key existed still confirms", async () => {
    const id = "legacy-no-phase";
    kv.set(
      `ask-proposal:${id}`,
      JSON.stringify({
        id,
        userId: "creator-1",
        createdAt: "2026-08-01T00:00:00.000Z",
        campaignId: null,
        items: [
          {
            ref: `${id}:0`,
            referenceType: "TREND_VIDEO",
            referenceId: "trend-0",
            postUrl: null,
            handle: "@c0",
            thumbnailUrl: null,
            postedAt: null,
            hasScript: true,
          },
        ],
      }),
    );

    const res = await route.POST(confirmReq({ proposalId: id }));
    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].creativePhase).toBe("NOT_STARTED");
    expect(store.rows[0].status).toBe("SCHEDULED");
  });
});

describe("⛳ a non-POSTED named stage is still only a label", () => {
  it.each(["FILMING", "EDITING", "FEEDBACK"] as const)(
    "%s writes the phase and keeps SCHEDULED",
    async (phase) => {
      const proposalId = await proposePhased(phase);
      await route.POST(confirmReq({ proposalId }));
      expect(store.rows[0].creativePhase).toBe(phase);
      expect(store.rows[0].status).toBe("SCHEDULED");
    },
  );
});
