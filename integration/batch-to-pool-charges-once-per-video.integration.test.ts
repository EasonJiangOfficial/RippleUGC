import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestPrisma, resolveTestDatabaseUrl } from "./db";

/**
 * REAL-POSTGRES PROOF THAT A BATCH SENT TO RIPPLE'S EDITORS CHARGES EXACTLY
 * ONCE PER VIDEO, AND THAT A SECOND PRESS CHARGES NOTHING.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * Owner, 2026-08-28: *"mount it"* — the ruling that turned the planner
 * slide-out's batch send into a rail that spends money. Before it, that panel
 * reached one destination (the org's own assigned editor) and cost nothing.
 * The pool rail it now offers debits `priceCredits("EDIT", 1)` per video
 * inside `createEditRequest`'s own transaction, N times in one press.
 *
 * The two ways that goes wrong are BOTH invisible to a unit test:
 *
 *   1. N videos charge more than N times — a retry, a double press, or a
 *      reconnect raising a second request for a row that already has one.
 *   2. The batch half-commits — some rows charged, others refused — which is
 *      the worst outcome available to this feature and the reason the panel
 *      refuses the whole batch up front on an insufficient balance.
 *
 * ═══ WHY IT CANNOT BE A UNIT TEST ══════════════════════════════════════════
 * Every test under `lib/editor/__tests__` mocks `@/lib/prisma`. A mock has no
 * transaction, no `CreditAccount.balanceCredits` numeric column, no `@id`
 * conflict on the deterministic client-key id, and no 25P02 abort semantics.
 * So it can assert that a debit FUNCTION was called and nothing more — it can
 * never prove that money moved once, or that the second press moved none. A
 * mocked debit is a receipt written by the thing being audited.
 *
 * ═══ WHAT IS SIMULATED, AND WHAT IS NOT ════════════════════════════════════
 * REAL: Postgres, the credit ledger and its balance, `createEditRequest` end
 * to end including the deterministic `clientKey` collapse.
 * NOT EXERCISED HERE: the HTTP hop. `PATCH /api/posts/[id]` derives the very
 * key asserted below (`post-handoff:<postId>`, see that route's
 * `RIPPLE_POOL_TARGET` branch) and the browser loop
 * (`poolBatchSendDeps`, components/posts/composer/BatchSendToEditorPanel.tsx)
 * mints one row per video and sends one PATCH each. This file pins the half
 * that holds the money.
 *
 * ⚠️ DOES NOT TRUNCATE. Uniquely-named rows, deleted by name in `afterAll`.
 */

// The domain layer uses the `@/lib/prisma` SINGLETON, which reads DATABASE_URL
// at import time. Pin it BEFORE that module loads — hence the dynamic import.
process.env.DATABASE_URL = resolveTestDatabaseUrl();
const { createEditRequest } = await import("@/lib/editor/requests");
const { priceCredits } = await import("@/lib/credits/rates");

const prisma = makeTestPrisma();

const SUFFIX = "batch-pool-charge";
const CREATOR_ID = `usr_creator_${SUFFIX}`;
/** The three planner rows one batch of three mints, one per video. */
const POST_IDS = [1, 2, 3].map((n) => `sp_${SUFFIX}_${n}`);
const REFERENCE_URL = "https://www.tiktok.com/@ripple/video/7000000000000000001";
/** The included-edits case: its own creator and its own three rows. */
const INCLUDED_CREATOR_ID = `usr_creator_${SUFFIX}_included`;
const INCLUDED_POST_IDS = [1, 2, 3].map((n) => `sp_${SUFFIX}_included_${n}`);

/** ⛳ THE RATE IS READ, NEVER TYPED. Two docblocks in this repo said "50
 *  credits" for a month after that rate moved; a test that hard-codes today's
 *  number is the same bug with a green tick on it. */
const EDIT_COST = priceCredits("EDIT", 1);
const STARTING_BALANCE = EDIT_COST * 10;

/**
 * The key `PATCH /api/posts/[id]`'s pool branch derives for a row with no
 * cancelled attempts. Stable across a retry of the same video, different for
 * every video, because every video on the board mints its own row.
 */
const clientKeyFor = (postId: string) => `post-handoff:${postId}`;

async function balance(): Promise<number> {
  const account = await prisma.creditAccount.findUnique({
    where: { userId: CREATOR_ID },
    select: { balanceCredits: true },
  });
  return Number(account?.balanceCredits ?? 0);
}

async function cleanup(): Promise<void> {
  const users = [CREATOR_ID, INCLUDED_CREATOR_ID];
  await prisma.editRequest.deleteMany({ where: { creatorUserId: { in: users } } });
  await prisma.scheduledPost.deleteMany({ where: { id: { in: [...POST_IDS, ...INCLUDED_POST_IDS] } } });
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: { in: users } } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
  await prisma.creditAccount.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
}

/** One press of "Send 3 videos to Ripple editors", as the browser loop runs it. */
async function pressSend() {
  const results = [];
  for (const postId of POST_IDS) {
    results.push(
      await createEditRequest({
        creatorUserId: CREATOR_ID,
        plan: "PRO",
        // Attached to the row by the panel BEFORE the hand-off — see
        // `poolBatchSendDeps`. Without it every item is NO_REFERENCE_VIDEO.
        referenceVideoId: REFERENCE_URL,
        referenceVideoType: null,
        referenceVideoSnapshot: null,
        brandId: null,
        campaignId: null,
        caption: null,
        scheduledPostId: postId,
        clientKey: clientKeyFor(postId),
      }),
    );
  }
  return results;
}

/**
 * Owner, 2026-10-23: Pro and Max include an admin-set number of edits a month,
 * and only the videos over it debit. The first suite below is about the PAID
 * rail, so it runs with a limit of 1 that a seeded earlier edit has already
 * used (every video debits). A limit of 0 is NOT that: 0 means editing is
 * PAUSED and every send is refused (lib/editor/monthly-edit-budget.ts). The
 * last suite sets one included edit. Both are put back in `afterAll`.
 */
/** This month's one included edit, already spent before the batch. */
const USED_EDIT_ID = `er_${SUFFIX}_used`;
/** Only the batch's own requests, never the seeded used edit. */
const BATCH_REQUESTS = { creatorUserId: CREATOR_ID, scheduledPostId: { in: POST_IDS } };
let savedEditLimits: { proMonthlyEditLimit: number | null; maxMonthlyEditLimit: number | null } | null = null;
async function setEditLimits(pro: number | null, max: number | null) {
  await prisma.siteSettings.upsert({
    where: { id: "default" },
    create: { id: "default", proMonthlyEditLimit: pro, maxMonthlyEditLimit: max },
    update: { proMonthlyEditLimit: pro, maxMonthlyEditLimit: max },
  });
}

beforeAll(async () => {
  await cleanup();
  savedEditLimits = await prisma.siteSettings.findUnique({
    where: { id: "default" },
    select: { proMonthlyEditLimit: true, maxMonthlyEditLimit: true },
  });
  await setEditLimits(1, 1);
  await prisma.user.create({
    data: {
      id: CREATOR_ID,
      email: `creator+${SUFFIX}@example.test`,
      name: "Batch Pool Creator",
      plan: "PRO",
    },
  });
  await prisma.creditAccount.create({
    data: {
      userId: CREATOR_ID,
      balanceCredits: STARTING_BALANCE,
      lifetimeGrantedCredits: STARTING_BALANCE,
    },
  });
  // Spends the month's one included edit, so every video in the batch debits.
  await prisma.editRequest.create({
    data: {
      id: USED_EDIT_ID,
      creatorUserId: CREATOR_ID,
      referenceVideoId: REFERENCE_URL,
      claimDeadlineAt: new Date(Date.now() + 86_400_000),
    },
  });
  // The three planner rows the batch minted. Raw clips, no finished cut —
  // exactly what a `POST /api/posts/draft` row looks like.
  await prisma.scheduledPost.createMany({
    data: POST_IDS.map((id, i) => ({
      id,
      userId: CREATOR_ID,
      description: `Batch pool video ${i + 1}`,
      scheduledAt: new Date(Date.now() + (i + 1) * 3_600_000),
      creativePhase: "NOT_STARTED" as const,
      // The panel attaches the reference to the row BEFORE the hand-off, and
      // `createEditRequest` refuses a `post-handoff:` key whose post has none.
      referenceVideoId: REFERENCE_URL,
    })),
  });
});

afterAll(async () => {
  await cleanup();
  if (savedEditLimits) {
    await setEditLimits(savedEditLimits.proMonthlyEditLimit, savedEditLimits.maxMonthlyEditLimit);
  } else {
    await prisma.siteSettings.deleteMany({ where: { id: "default" } });
  }
  await prisma.$disconnect();
});

describe("a batch of three sent to Ripple's editors", () => {
  it("raises exactly three requests and takes exactly three times the rate", async () => {
    const before = await balance();
    expect(before).toBe(STARTING_BALANCE);

    const results = await pressSend();

    // Every one landed. A partial success here would mean the batch charged
    // for some videos and refused others, which is the outcome the panel's
    // up-front whole-batch refusal exists to make unreachable.
    for (const r of results) expect(r.ok).toBe(true);

    const rows = await prisma.editRequest.findMany({
      where: BATCH_REQUESTS,
      select: { id: true, scheduledPostId: true, creditsCharged: true },
      orderBy: { scheduledPostId: "asc" },
    });
    expect(rows).toHaveLength(3);
    // ⛳ ONE REQUEST PER VIDEO, EACH POINTING AT ITS OWN ROW. Three requests on
    // one post would be three charges for one video.
    expect(rows.map((r) => r.scheduledPostId).sort()).toEqual([...POST_IDS].sort());
    for (const r of rows) expect(Number(r.creditsCharged)).toBe(EDIT_COST);

    // ⛔ THE MONEY, MEASURED ON THE ACCOUNT AND NOT ON THE ROWS.
    expect(await balance()).toBe(STARTING_BALANCE - 3 * EDIT_COST);

    // ── THE SECOND, INDEPENDENT RECORD OF THE SAME THREE DEBITS ──────────
    // The cached `balanceCredits` above and the LEDGER are written by the same
    // transaction and are two different things to be wrong about. Three
    // entries, each of exactly one edit's rate, and nothing else: a fourth
    // entry, or one of a different size, is a charge nobody quoted.
    //
    // ⚠️ The opening balance is seeded straight onto the account with no GRANT
    // entry, so the ledger SUM is the spend alone and is deliberately compared
    // against that rather than against the cached column.
    const entries = await prisma.creditLedgerEntry.findMany({
      where: { userId: CREATOR_ID },
      select: { amountCredits: true, refId: true },
    });
    expect(entries).toHaveLength(3);
    for (const e of entries) expect(Number(e.amountCredits)).toBe(-EDIT_COST);
    // One entry per REQUEST, so two debits can never hide behind one row.
    expect(new Set(entries.map((e) => e.refId)).size).toBe(3);
  });

  it("adds neither a request nor a debit when the same press happens twice", async () => {
    const afterFirst = await balance();

    const results = await pressSend();

    // ⛳ REPORTED AS A DUPLICATE, NOT AS A FRESH SEND. `createEditRequest`
    // mints the row id from the client key, finds the request that already
    // exists, and returns without charging — which is what makes a
    // double-press, a reconnect and a retry all cost the same as one press.
    for (const r of results) {
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.duplicate).toBe(true);
    }

    expect(
      await prisma.editRequest.count({ where: BATCH_REQUESTS }),
    ).toBe(3);
    expect(await balance()).toBe(afterFirst);
  });

  it("gives every video its OWN key, so one video's send never eats another's", async () => {
    // The keys are what the whole idempotence rests on: if they collapsed
    // across videos, a batch of three would raise ONE request and the creator
    // would be handed one edit for three videos' worth of clips.
    const keys = POST_IDS.map(clientKeyFor);
    expect(new Set(keys).size).toBe(3);

    const ids = await prisma.editRequest.findMany({
      where: BATCH_REQUESTS,
      select: { id: true },
    });
    expect(new Set(ids.map((r) => r.id)).size).toBe(3);
  });
});

describe("a batch of three with ONE included edit left this month (2026-10-23)", () => {
  it("debits only the two videos over the limit, once each", async () => {
    await setEditLimits(1, 1);
    await prisma.user.create({
      data: { id: INCLUDED_CREATOR_ID, email: `creator+${SUFFIX}-included@example.test`, name: "Included Creator", plan: "PRO" },
    });
    await prisma.creditAccount.create({ data: { userId: INCLUDED_CREATOR_ID, balanceCredits: STARTING_BALANCE } });
    await prisma.scheduledPost.createMany({
      data: INCLUDED_POST_IDS.map((id, i) => ({
        id,
        userId: INCLUDED_CREATOR_ID,
        description: `Included video ${i + 1}`,
        scheduledAt: new Date(Date.now() + (i + 1) * 3_600_000),
        creativePhase: "NOT_STARTED" as const,
        referenceVideoId: REFERENCE_URL,
      })),
    });

    const results = [];
    for (const postId of INCLUDED_POST_IDS) {
      results.push(await createEditRequest({
        creatorUserId: INCLUDED_CREATOR_ID,
        plan: "PRO",
        referenceVideoId: REFERENCE_URL,
        scheduledPostId: postId,
        clientKey: clientKeyFor(postId),
      }));
    }
    expect(results.map((r) => (r.ok ? r.creditsCharged : r.reason))).toEqual([0, EDIT_COST, EDIT_COST]);

    const entries = await prisma.creditLedgerEntry.findMany({
      where: { userId: INCLUDED_CREATOR_ID },
      select: { amountCredits: true, unitCount: true, type: true },
    });
    expect(entries).toHaveLength(2);
    for (const e of entries) {
      expect(e.type).toBe("DEBIT");
      expect(Number(e.amountCredits)).toBe(-EDIT_COST);
      expect(e.unitCount).toBe(1);
    }
    const account = await prisma.creditAccount.findUnique({ where: { userId: INCLUDED_CREATOR_ID } });
    expect(Number(account?.balanceCredits)).toBe(STARTING_BALANCE - 2 * EDIT_COST);
  });
});
