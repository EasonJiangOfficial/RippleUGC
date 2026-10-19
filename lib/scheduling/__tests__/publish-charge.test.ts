/**
 * THE PROMOTION CHARGE — `recordScheduledPostPublishable`, and
 * `enqueueScheduledPublish` wired to it.
 *
 * ⚠️ EVERY TEST BELOW IS ABOUT A **PREMIUM-RAIL** POST (2026-08-08). API
 * posting is not credit-metered on any plan any more, so `intent()` opts into
 * the partner rail and `beforeEach` configures the handoff Sheet — otherwise
 * there is no charge to double-charge and this whole suite would pass vacuously.
 * The FREE-by-default behaviour is pinned in its own describe block at the end.
 *
 * ═══ THE HOLE THIS CLOSES ═════════════════════════════════════════════════
 * The create-time charge (extension point 2) can only see row CREATION. A
 * videoless `CREATOR_DRAFT` shell is free there — correctly, it can never
 * publish — and becomes a real, publishable post through an UPDATE, which
 * reaches no creation hook. `EDIT_REQUEST_DELIVERY` rows are the same shape:
 * they land WITH a video and no targets, and lib/scheduling/types.ts:64-75 says
 * the posting credits fall due when the creator later schedules them.
 *
 * Neither system metered that transition. `app/api/posts/draft/route.ts:113-117`
 * claims the OLD daily quota is "enforced via PATCH /api/posts/[id]" and no such
 * call ever existed, so promotion was free under BOTH regimes.
 *
 * ═══ THE CLAIM THAT MATTERS MOST ══════════════════════════════════════════
 * Closing it introduces the opposite risk: charging at BOTH create and publish
 * would double-bill every ordinary creator post. It does not, and the reason is
 * structural rather than conditional — both seams pass the same
 * `scheduledPostChargeKey(postId)`, so the second is a replay ack. "Created,
 * then enqueued, charged exactly once" is the first test below.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

/** PRO's monthly allotment — read, never re-typed (it moved to 55 on 2026-08-08). */
const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
/** What ONE premium (partner warmup+post) charge costs. 2 at rate table v2. */
const PREMIUM = priceCredits("PREMIUM_POST");

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const queue = vi.hoisted(() => ({ add: vi.fn(), enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queue.add },
  enqueuePostReminder: queue.enqueuePostReminder,
}));

const dest = vi.hoisted(() => ({
  resolve: vi.fn<() => "PUBLISH_QUEUE" | "EXTERNAL_SHEET">(() => "PUBLISH_QUEUE"),
}));
vi.mock("../destination", async (importOriginal) => ({
  // PARTIAL mock. Only the RESOLVER is replaced — `SHEET_HANDOFF_CLAIM_DATA` is
  // the REAL frozen fragment, so the marker assertions below are checked against
  // the constant production writes, not a copy that can drift from it.
  ...(await importOriginal<typeof import("../destination")>()),
  resolvePublishDestination: async () => dest.resolve(),
}));

const sheet = vi.hoisted(() => ({
  write: vi.fn<() => Promise<unknown>>(async () => ({ ok: true, updatedRange: "A1" })),
}));
vi.mock("@/lib/sheets/handoff-writer", () => ({
  writeScheduledPostToHandoffSheet: () => sheet.write(),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
/** The credit fake plus the ONE non-credit delegate `enqueue.ts` touches. */
const scheduledPost = { findUnique: vi.fn(async () => ({ publishTransport: null })), updateMany: vi.fn(async () => ({ count: 1 })) };
/**
 * The row's REAL `PostTarget` count — what the per-platform charge falls back
 * to when an intent carries no explicit `targetCount`. See the
 * "PER-PLATFORM PRICING" block at the bottom of this file.
 */
const postTarget = {
  count: vi.fn(async () => 0),
  // These legacy publishing intents contain no explicit Swello consent.
  findFirst: vi.fn(async () => null),
};
// The charge tests also pass fp.tx directly. Give that transaction the same
// native-only target lookup and row-lock surface as the enqueue client.
Object.assign(fp.client, {
  $queryRaw: vi.fn(async () => []),
});
Object.assign(fp.client.postTarget, { findFirst: postTarget.findFirst });
holder.current = new Proxy(
  {},
  {
    get: (_t, prop) =>
      prop === "scheduledPost"
        ? scheduledPost
        : prop === "postTarget"
          ? postTarget
          : (fp.client as unknown as Record<string, unknown>)[prop as string],
  },
);

import { grantCycleCredits } from "@/lib/credits/cycle";
import { debitCredits } from "@/lib/credits/debit";
import { createScheduledPostRow } from "../create";
import { enqueueScheduledPublish } from "../enqueue";
import {
  ScheduleChargeUnroutableError,
  ScheduleCreditsRefusedError,
  recordScheduledPostPublishable,
  scheduledPostChargeKey,
  SCHEDULED_POST_REF_TYPE,
} from "../hooks";
import type { ScheduleIntent } from "../types";

const USER = "u_creator";
const POST = "post_1";
const AT = new Date("2026-08-01T14:00:00.000Z");

function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: USER,
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    plan: "PRO",
    // ⬅️ 2026-08-08. The API rail is FREE, so a default-shaped intent costs
    // nothing and every charge assertion in this file would be vacuously true
    // without this. Opting in is what makes the post a 2-credit PREMIUM_POST.
    premiumRail: true,
    // ⬅️ 2026-08-12 — the campaign gate. Threaded (not left to the DB
    // fallback: the fake Prisma above has no `campaign` delegate) so this
    // file keeps testing the double-charge/promotion claims it exists for.
    // The negative case has its own describe block.
    campaignBoosted: true,
    // ⬅️ 2026-08-12 — the per-platform count, EXPLICIT. `premiumPostUnitCount`
    // no longer falls back to an unfenced read, so a premium intent must carry
    // either its own validated count or a transaction to read one in. One
    // platform keeps every "costs PREMIUM" assertion below reading as before;
    // the PER-PLATFORM block overrides it to `undefined` on purpose.
    targetCount: 1,
    ...over,
  };
}

const balance = async () => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId: USER } });
  // `.toNumber()`: `balanceCredits` is a `Prisma.Decimal` (the column moved
  // off `Int` on 2026-08-12 for per-platform PREMIUM_POST pricing).
  return acct ? acct.balanceCredits.toNumber() : null;
};

const debitEntries = () => [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");

/**
 * The credit fake's transaction, widened with the ONE non-credit delegate the
 * per-platform price reads: `postTarget.count`.
 *
 * ⛳ IT HAS TO BE A TRANSACTION NOW. `premiumPostUnitCount` no longer falls back
 * to a bare-client read — an unfenced count can be changed by a concurrent
 * retarget between PRICING and DELIVERY — so the row's real platform count is
 * readable only through the transaction that also commits the destination.
 */
const txWithTargets = new Proxy(
  {},
  {
    get: (_t, prop) =>
      prop === "postTarget"
        ? postTarget
        : (fp.tx as unknown as Record<string, unknown>)[prop as string],
  },
) as unknown as NonNullable<ScheduleIntent["tx"]>;

beforeEach(() => {
  fp.reset();
  vi.clearAllMocks();
  // The premium rail is only DELIVERABLE when the handoff Sheet is configured,
  // and `isPremiumRailIntent` refuses to charge for an undeliverable rail (a
  // creator must never pay for a partner post that quietly auto-published). So
  // the charge tests have to stand in a configured environment. Derived from the
  // exported list so a fifth required variable cannot silently un-configure this.
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  dest.resolve.mockReturnValue("PUBLISH_QUEUE");
  sheet.write.mockImplementation(async () => ({ ok: true, updatedRange: "A1" }));
  scheduledPost.updateMany.mockImplementation(async () => ({ count: 1 }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("NO DOUBLE CHARGE — create then enqueue costs exactly ONE credit", () => {
  it("a CREATOR_API post charged at creation is NOT charged again at enqueue", async () => {
    // ⚠️ THE MUTATION SENTINEL FOR THE DOUBLE-CHARGE GUARD. Give the publish
    // seam its own idempotency key (say `publish:${postId}`) instead of
    // `scheduledPostChargeKey`, and this drops by another PREMIUM — every
    // premium post silently costs twice.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    // The PREMIUM rail is the only rail that costs anything, so the enqueue
    // seam has to be resolving to it for "not charged again" to mean anything.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    await createScheduledPostRow(intent({ tx: fp.tx }), async () => ({ id: POST }));
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);

    await enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() });

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
    // ONE debit entry, not two — the ledger is the authority, not the balance.
    expect(debitEntries().length).toBe(1);
  });

  it("both seams use the SAME key, derived from the post id alone", async () => {
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    await createScheduledPostRow(intent({ tx: fp.tx }), async () => ({ id: POST }));
    await enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() });

    const entry = debitEntries()[0];
    expect(entry.idempotencyKey).toBe(scheduledPostChargeKey(POST));
    // The refType/refId pair the worker's permanent-failure REFUND is bounded
    // over. A publish-seam charge keyed on anything else would be unrefundable.
    expect(entry.refType).toBe(SCHEDULED_POST_REF_TYPE);
    expect(entry.refId).toBe(POST);
  });

  it("re-enqueueing the same post any number of times stays at one credit", async () => {
    // Rescheduling mints a fresh publishJobId and re-enters this seam. A
    // creator must not pay again for moving a post an hour later.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    await createScheduledPostRow(intent({ tx: fp.tx }), async () => ({ id: POST }));

    for (let i = 0; i < 5; i += 1) {
      await enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() });
    }

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
    expect(debitEntries().length).toBe(1);
  });

  it("AN ALREADY-PAID POST STILL PUBLISHES ON A ZERO BALANCE", async () => {
    // The replay ack is checked BEFORE the balance gate (lib/credits/debit.ts:135-143).
    // Without that ordering, a creator who spent their last credit on this very
    // post would be blocked from publishing the post they just paid for.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01", credits: PREMIUM });
    await createScheduledPostRow(intent({ tx: fp.tx }), async () => ({ id: POST }));
    expect(await balance()).toBe(0);

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent() }),
    ).resolves.toMatchObject({ postId: POST, destination: "EXTERNAL_SHEET" });
    expect(sheet.write).toHaveBeenCalledTimes(1);
  });
});

describe("PROMOTION — a row that was FREE at creation pays when it becomes a post", () => {
  it("a CREATOR_DRAFT shell is free at creation and CHARGED at the publish seam", async () => {
    // The whole gap, end to end.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(
      intent({ origin: "CREATOR_DRAFT", hasVideo: false, hasTargets: false, willPublish: false, tx: fp.tx }),
      async () => ({ id: POST }),
    );
    expect(await balance()).toBe(PRO_CREDITS); // free — nothing to publish yet

    await recordScheduledPostPublishable(intent({ origin: "CREATOR_DRAFT" }), POST, "EXTERNAL_SHEET");

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
  });

  it("an EDIT_REQUEST_DELIVERY row is free at creation and CHARGED when scheduled", async () => {
    // types.ts:64-75 — the 4 EDIT credits were taken at request submission, so
    // charging at creation would bill 6 for one edit. The PREMIUM_POST credits
    // are owed at this later moment, and before this seam existed they were
    // never taken.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(
      intent({ origin: "EDIT_REQUEST_DELIVERY", hasTargets: false, willPublish: false, tx: fp.tx }),
      async () => ({ id: POST }),
    );
    expect(await balance()).toBe(PRO_CREDITS);

    await recordScheduledPostPublishable(intent({ origin: "EDIT_REQUEST_DELIVERY" }), POST, "EXTERNAL_SHEET");

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
    expect(debitEntries().length).toBe(1);
  });

  it("ORIGIN IS NOT CONSULTED HERE — every origin's row pays once it can publish", async () => {
    // The deliberate difference from the create seam. `CHARGEABLE_SCHEDULE_ORIGINS`
    // answers "was CREATING this a deliberate act"; by publish time that is the
    // wrong question, and honouring it would leave three free posting rails.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    const freeAtCreate = ["CREATOR_DRAFT", "PLANNER_DAILY_ROWS", "EDIT_REQUEST_DELIVERY"] as const;
    for (const [i, origin] of freeAtCreate.entries()) {
      await recordScheduledPostPublishable(intent({ origin }), `p_${i}`, "EXTERNAL_SHEET");
    }

    expect(await balance()).toBe(PRO_CREDITS - 3 * PREMIUM);
  });

  it("a videoless row is still free — there is nothing to publish", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    await recordScheduledPostPublishable(intent({ hasVideo: false }), POST, "EXTERNAL_SHEET");
    expect(await balance()).toBe(PRO_CREDITS);
    expect(fp.ledgerEntries.size).toBe(1); // the GRANT only
  });
});

describe("REFUSAL — nothing is minted, queued or handed off", () => {
  it("throws BEFORE the publishJobId write and BEFORE postQueue.add", async () => {
    // The ordering IS the safety argument: the charge runs first, so a refused
    // post is left exactly as unpublishable as it already was. Move the call
    // below either write and a refused post is already on a rail.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    fp.seedUser({ id: USER, plan: "PRO" });

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent({ plan: null }) }),
    ).rejects.toBeInstanceOf(ScheduleCreditsRefusedError);

    expect(scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(queue.enqueuePostReminder).not.toHaveBeenCalled();
    expect(sheet.write).not.toHaveBeenCalled();
  });

  it("carries the numbers the buy-top-ups upsell needs (spec Q6)", async () => {
    // Funded to ONE credit short of a FOUR-platform premium post (2 credits at
    // 0.5/platform), so the shortfall is a real partial rather than the whole
    // price. A single-platform post (0.5 credits) leaves no room to be a whole
    // credit short while staying a valid positive grant, which is why this
    // uses the 4-platform total.
    const requiredForFourPlatforms = PREMIUM * 4;
    await grantCycleCredits({
      userId: USER,
      plan: "PRO",
      cycleKey: "2026-08-01",
      credits: requiredForFourPlatforms - 1,
    });

    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    const err = await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ targetCount: 4 }),
    }).catch((e) => e);

    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(err.reason).toBe("INSUFFICIENT_CREDITS");
    expect(err.requiredCredits).toBe(requiredForFourPlatforms);
    expect(err.balanceCredits).toBe(requiredForFourPlatforms - 1);
    expect(err.shortfallCredits).toBe(1);
  });

  it("refuses the SHEET rail too — and writes no Sheet row and no handoff marker", async () => {
    // ⚠️ EXTERNAL_SHEET **IS** the premium rail, and the premium rail is the only
    // thing that costs credits. A charge placed after the destination is
    // DELIVERED would make the expensive rail the free one — the worst possible
    // place to leak, since every post on it costs the owner ~$0.53 at the
    // partner. The destination is now resolved ONCE and handed to the charge,
    // so the seam sits between the RESOLUTION and the DELIVERY.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    fp.seedUser({ id: USER, plan: "PRO" });

    await expect(
      enqueueScheduledPublish({ postId: POST, scheduledAt: AT, intent: intent({ plan: null }) }),
    ).rejects.toBeInstanceOf(ScheduleCreditsRefusedError);

    expect(sheet.write).not.toHaveBeenCalled();
    expect(scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("charges the SHEET rail on success, exactly once", async () => {
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    const job = await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent(),
    });

    expect(job.destination).toBe("EXTERNAL_SHEET");
    expect(job.jobId).toBe(null);
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
  });
});

describe("OWNER SPEC Q8 — LITE is outside the credit system at this seam too", () => {
  it("a LITE creator is never charged and never blocked", async () => {
    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ plan: "LITE" }),
    });

    expect(queue.add).toHaveBeenCalledTimes(1);
    // No account was materialised — a LITE row with a permanent 0 balance is
    // the trap lib/credits/plans.ts exists to prevent.
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("resolves the plan from the database when the intent omits it", async () => {
    // The worker's Drive dispatch has no session and passes no plan; a seam
    // that treated "no plan supplied" as "not metered" would hand out free
    // posts on exactly that path.
    dest.resolve.mockReturnValue("EXTERNAL_SHEET");
    fp.seedUser({ id: USER, plan: "PRO" });
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ plan: null }),
    });

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
  });
});

describe("⛳ THE API RAIL IS FREE — the 2026-08-08 ladder, pinned as a POSITIVE fact", () => {
  // These four are the counterweight to every charge test above. The suite opts
  // INTO the premium rail by default precisely because the default is free, and
  // "free" is the property that must not regress: LITE holds zero credits and
  // posts 40x/day, so any credit price on API posting locks the entry tier out
  // of the product entirely.

  it("a post that did NOT opt in to the premium rail costs NOTHING, even on PRO", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(
      intent({ premiumRail: false, campaignBoosted: false, tx: fp.tx }),
      async () => ({ id: POST }),
    );
    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ premiumRail: false, campaignBoosted: false }),
    });

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
    expect(queue.add).toHaveBeenCalledTimes(1); // ...and it still publishes
  });

  it("an ABSENT premiumRail flag means the API rail — undefined is not 'maybe'", async () => {
    // Every production caller today omits the field entirely. If `undefined`
    // were treated as anything but false, the whole fleet would start paying.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    const noFlag = intent({ campaignBoosted: false });
    delete (noFlag as { premiumRail?: boolean | null }).premiumRail;

    await createScheduledPostRow({ ...noFlag, tx: fp.tx }, async () => ({ id: POST }));

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
  });

  it("a new Boosted post selects Swello without charging or falling back when the Sheet is absent", async () => {
    vi.unstubAllEnvs();
    for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, "");
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    const row = { id: POST, userId: USER, premiumRail: true, status: "SCHEDULED", campaignId: "camp", publishTransport: null as string | null, publishHandoff: null, publishJobId: null };
    const tx = {
      $queryRaw: vi.fn(async () => []),
      scheduledPost: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => where.id === row.id ? { ...row } : null),
        update: vi.fn(async ({ data }: { data: { publishTransport: string } }) => Object.assign(row, data)),
      },
      postTarget: { findMany: vi.fn(async () => [{ id: "target", connectedAccountId: "ig", connectedAccount: { swelloAccountMapping: null } }]) },
    };
    await createScheduledPostRow(intent({ tx: tx as never }), async () => ({ id: POST }));

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
    expect(row.publishTransport).toBe("SWELLO_PENDING");
    expect(row.publishHandoff).toBeNull();
    expect(row.publishJobId).toBeNull();
    expect(sheet.write).not.toHaveBeenCalled();
  });

  it("a LITE creator asking for the premium rail is downgraded, not charged and not blocked", async () => {
    // LITE has no credits at all, so a stray flag must never become a refusal.
    // `resolvePublishRouting` downgrades an ineligible plan rather than throwing.
    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ plan: "LITE", premiumRail: true }),
    });

    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
  });
});

describe("PER-PLATFORM PRICING — an intent with no targetCount reads the REAL one", () => {
  /**
   * ⛔ THE UNDER-CHARGE THIS PINS. Rate table v3 prices `PREMIUM_POST` PER
   * PLATFORM TARGET, but `premiumPostUnitCount` defaulted to 1 whenever a
   * caller omitted `targetCount`. Two live premium-rail seams omit it, because
   * they build their intent from the ROW rather than from a request body:
   *
   *   · `lib/messaging/index.ts`'s BRAND APPROVAL — the moment a held post's
   *     rail is chosen and, per its own docblock, "the moment the premium
   *     price falls due". A post created with `willPublish: false` is NOT
   *     charged at creation, so this seam takes the ONLY charge that post ever
   *     pays.
   *   · any future seam that follows the same shape.
   *
   * At the 4-platform ceiling that billed 0.5 credits ($0.50) for a post the
   * partner bills the owner $0.80 for — a charge BELOW COST, and the customer
   * paying a quarter of the price the composer quoted them.
   */
  it("charges per PostTarget row when the caller omitted targetCount", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    // 4 targets, none of them a free platform.
    postTarget.count.mockImplementation((async ({ where }: { where: { connectedAccount?: unknown } }) => where.connectedAccount ? 0 : 4) as never);

    await recordScheduledPostPublishable(
      intent({ targetCount: undefined, tx: txWithTargets }),
      POST,
      "EXTERNAL_SHEET",
    );

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM * 4);
    expect(debitEntries()[0].unitCount).toBe(4);
  });

  it("D2: the fallback count leaves free Snapchat targets out of the price", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    // 3 targets, one of them Snapchat.
    postTarget.count.mockImplementation((async ({ where }: { where: { connectedAccount?: unknown } }) => where.connectedAccount ? 1 : 3) as never);

    await recordScheduledPostPublishable(
      intent({ targetCount: undefined, tx: txWithTargets }),
      POST,
      "EXTERNAL_SHEET",
    );

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM * 2);
    expect(postTarget.count).toHaveBeenCalledWith({ where: { scheduledPostId: POST, connectedAccount: { platform: { in: ["SNAPCHAT"] } } } });
  });

  it("N3: an all-Snapchat post counts 0 platforms and is never debited (the floor of 1 is only for no targets)", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    // 2 targets, both Snapchat (free, D2).
    postTarget.count.mockImplementation((async ({ where }: { where: { connectedAccount?: unknown } }) => where.connectedAccount ? 2 : 2) as never);

    await recordScheduledPostPublishable(
      intent({ targetCount: undefined, tx: txWithTargets }),
      POST,
      "EXTERNAL_SHEET",
    );

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
  });

  // ═══ ⛔ AND THE COUNT MAY NOT COME FROM ANYWHERE ELSE ════════════════════
  //
  // The fallback used to read through `intent.tx ?? prisma`, so a caller with
  // no transaction priced the post from an UNFENCED count. That is a race, not
  // a rounding error: a retarget committing between this read and the write
  // that commits the destination delivers N platforms at an (N−1)-platform
  // price, and nothing in the ledger or the Sheet records the discrepancy.
  //
  // With neither an explicit count nor a transaction there is no honest answer,
  // so it REFUSES rather than guessing one.
  it("REFUSES to price a premium post from an unfenced count (no targetCount, no tx)", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    postTarget.count.mockResolvedValue(4);

    await expect(
      recordScheduledPostPublishable(
        intent({ targetCount: undefined }),
        POST,
        "EXTERNAL_SHEET",
      ),
    ).rejects.toBeInstanceOf(ScheduleChargeUnroutableError);

    // Fail CLOSED means nothing was charged AND nothing was read off the bare
    // client behind the seam's back.
    expect(await balance()).toBe(PRO_CREDITS);
    expect(postTarget.count).not.toHaveBeenCalled();
  });

  it("an EXPLICIT targetCount still wins — the row's targets may not exist yet", async () => {
    // PATCH /api/posts/[id]'s draft-finalize branch charges BEFORE it writes
    // the targets, so the count it passes is the only correct one and a row
    // query would read 0.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    postTarget.count.mockResolvedValue(0);

    await recordScheduledPostPublishable(intent({ targetCount: 3 }), POST, "EXTERNAL_SHEET");

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM * 3);
    expect(postTarget.count).not.toHaveBeenCalled();
  });

  it("a row with no targets yet still prices a positive integer, never 0", async () => {
    // `priceCredits` throws on a non-positive unitCount, and a throw here would
    // turn a metering gap into a 500 on the approval button.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });
    postTarget.count.mockResolvedValue(0);

    await recordScheduledPostPublishable(
      intent({ targetCount: undefined, tx: txWithTargets }),
      POST,
      "EXTERNAL_SHEET",
    );

    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
  });
});

describe("⛳ THE CAMPAIGN GATE (owner, 2026-08-12): the promotion charge also requires a BOOSTED campaign", () => {
  it("does NOT charge at promotion when the campaign is NOT boosted", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    // A non-boosted campaign resolves to the API rail — and THAT resolution,
    // not a second opinion inside the seam, is what makes the post free.
    await recordScheduledPostPublishable(
      intent({ campaignBoosted: false }),
      POST,
      "PUBLISH_QUEUE",
    );

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
  });

  // ═══ ⛔ THE ROUTING/CHARGING SPLIT — THE DEFECT THIS SIGNATURE KILLS ══════
  //
  // The seam used to answer "is this premium?" for itself, from its own
  // `campaignBoosted` read, while `resolvePublishDestination` answered the same
  // question from its own read to decide where the post actually goes. Two
  // reads of mutable state is two answers, and both orderings are money:
  //
  //   · routed to the partner, then the campaign is un-boosted → the seam's
  //     later read says "not premium" → the partner delivers, NOTHING is billed;
  //   · routed to the queue, then the campaign is boosted → the seam's later
  //     read says "premium" → credits taken for a post that auto-published free.
  //
  // Both of these are now unrepresentable rather than unlikely: the seam has no
  // opinion to disagree with. These two tests pin that by handing it an intent
  // whose `campaignBoosted` CONTRADICTS the destination, and asserting the
  // destination wins every time.
  it("charges a post routed to the partner even though its intent says NOT boosted", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await recordScheduledPostPublishable(
      intent({ campaignBoosted: false }),
      POST,
      "EXTERNAL_SHEET",
    );

    // Delivered by the partner ⇒ billed. A stale "not boosted" on the intent
    // cannot buy a free partner post.
    expect(await balance()).toBe(PRO_CREDITS - PREMIUM);
  });

  it("does NOT charge a post routed to the queue even though its intent says BOOSTED", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await recordScheduledPostPublishable(
      intent({ campaignBoosted: true, premiumRail: true }),
      POST,
      "PUBLISH_QUEUE",
    );

    // Auto-published on the free API rail ⇒ not billed. A stale "boosted"
    // cannot charge a customer for a rail they did not get.
    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
  });

  it("does NOT charge the create-then-enqueue path when the campaign is NOT boosted", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-08-01" });

    await createScheduledPostRow(
      intent({ campaignBoosted: false, tx: fp.tx }),
      async () => ({ id: POST }),
    );
    await enqueueScheduledPublish({
      postId: POST,
      scheduledAt: AT,
      intent: intent({ campaignBoosted: false }),
    });

    expect(await balance()).toBe(PRO_CREDITS);
    expect(debitEntries()).toEqual([]);
    expect(queue.add).toHaveBeenCalledTimes(1); // still publishes, on the free rail
  });
});
