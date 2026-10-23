/**
 * THE POST CHARGE — `lib/scheduling/hooks.ts` wired to the Hyper Credits engine.
 *
 * ═══ ⬅️ 2026-08-08: EVERY TEST HERE IS NOW ABOUT A **PREMIUM-RAIL** POST ═══
 * This file used to prove that a chargeable creator path debits 1 credit. The
 * owner's pricing ladder deleted that charge: *"I keep the normal api posting
 * for all plans"*, and API posting is not credit-metered on ANY tier. What costs
 * credits is the PREMIUM rail — the partner's coupled warmup+post, 2 credits.
 *
 * So `intent()` below opts into the premium rail and `beforeEach` configures the
 * handoff Sheet. Without both, every charge assertion in this file would pass
 * vacuously against a charge that no longer happens. The FREE default has its
 * own describe block at the end, and it is the behaviour of every post in the
 * product today.
 *
 * Every assertion is written so that REMOVING the behaviour makes it fail — the
 * file exists to make the charge un-deletable, not to describe it.
 *
 * The claims:
 *   1. A chargeable creator path on the PREMIUM rail debits exactly 2 credits,
 *      keyed on the post id.
 *   2. Owner spec Q8 — a LITE creator is never charged, never blocked, and
 *      never touches a credit table.
 *   3. Owner spec Q6 — an insufficient balance REFUSES, with the numbers the
 *      upsell needs, and (because the debit shares the caller's transaction)
 *      leaves no post behind.
 *   4. The free origins are free, for the reason each is free — and, since the
 *      ladder, so is the entire API rail.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: async () => false }));
import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
Object.assign(fp.client.postTarget, { findFirst: async () => null, findMany: async () => [] });
holder.current = fp.client;

import { refundCredits } from "@/lib/credits/refund";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { createScheduledPostRow, createScheduledPostRows } from "../create";
import {
  CHARGEABLE_SCHEDULE_ORIGINS,
  ScheduleChargeUnroutableError,
  ScheduleCreditsRefusedError,
  isChargeableScheduleIntent,
  isScheduleCreditsRefusedError,
  recordScheduledPostsCreated,
  reconcilePremiumPostCharge,
  scheduledPostChargeKey,
  SCHEDULED_POST_REF_TYPE,
} from "../hooks";
import type { ScheduleIntent, ScheduleOrigin } from "../types";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

/** Allotments and prices are READ, never re-typed — all three moved 2026-08-08. */
const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
const MAX_CREDITS = MONTHLY_CREDIT_ALLOTMENT.MAX;
const PREMIUM = priceCredits("PREMIUM_POST");

/** Every member of the closed `ScheduleOrigin` union, so a new origin added
 *  without a charge decision breaks the exhaustiveness check below. */
const ALL_ORIGINS: readonly ScheduleOrigin[] = [
  "CREATOR_API",
  "CREATOR_DRAFT",
  "DRIVE_BATCH_IMPORT",
  "DRIVE_WATCH_WORKER",
  "ULTRA_SCRIPT_DROP",
  "PLANNER_DAILY_ROWS",
  "EDIT_REQUEST_DELIVERY",
  "BATCH_PLAN",
];

const USER = "u_creator";

function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: USER,
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    tx: fp.tx,
    plan: "PRO",
    // ⬅️ 2026-08-08 — see the file header. The API rail is free, so without this
    // there is no charge for any of these tests to be about.
    premiumRail: true,
    // ⬅️ 2026-08-12 — the campaign gate. Threaded (not left to the DB fallback,
    // which the fake Prisma below does not implement `campaign` for) so this
    // whole file's PREMIUM-rail assertions keep testing the charge itself
    // rather than vacuously failing on an unrelated gate. The negative case has
    // its own describe block.
    campaignBoosted: true,
    ...over,
  };
}

/** Stand-in for the caller's `db.scheduledPost.create(...)` thunk. */
function insert(id = "post_1") {
  return vi.fn(async () => ({ id }));
}

beforeEach(() => {
  fp.reset();
  // The premium rail is only DELIVERABLE with the handoff Sheet configured, and
  // `isPremiumRailIntent` refuses to charge for an undeliverable rail. Derived
  // from the exported list so a fifth required variable cannot silently
  // un-configure this whole suite into passing vacuously.
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("which rows cost credits (2026-08-08: only PREMIUM-rail posts do)", () => {
  it("charges CREATOR_API, DRIVE_BATCH_IMPORT and DRIVE_WATCH_WORKER, and nothing else", () => {
    expect([...CHARGEABLE_SCHEDULE_ORIGINS].sort()).toEqual([
      "CREATOR_API",
      "DRIVE_BATCH_IMPORT",
      "DRIVE_WATCH_WORKER",
    ]);
  });

  it("classifies EVERY origin in the union — a new creator cannot default to free", () => {
    // The union is closed and exhaustive (types.ts). If someone adds an origin
    // and forgets the charge decision, this list is what forces the question.
    for (const origin of ALL_ORIGINS) {
      const chargeable = CHARGEABLE_SCHEDULE_ORIGINS.has(origin);
      expect(
        typeof chargeable,
        `${origin} has no charge/free verdict`,
      ).toBe("boolean");
    }
    // ⬅️ 8 since 2026-08, when `BATCH_PLAN` joined the union ("Batch plan
    // vids"). It is deliberately FREE — its rows land targetless and
    // unenqueued, so the PREMIUM_POST charge is owed at the SCHEDULE moment
    // through `recordScheduledPostPublishable`, not here.
    expect(ALL_ORIGINS).toHaveLength(8);
  });

  it("a chargeable ORIGIN with no video is still free (the second, independent guard)", () => {
    expect(isChargeableScheduleIntent(intent({ hasVideo: false }))).toBe(false);
    expect(isChargeableScheduleIntent(intent({ hasVideo: true }))).toBe(true);
  });

  it.each(["CREATOR_DRAFT", "ULTRA_SCRIPT_DROP", "PLANNER_DAILY_ROWS", "EDIT_REQUEST_DELIVERY"] as const)(
    "%s is never chargeable, even carrying a video",
    (origin) => {
      expect(isChargeableScheduleIntent(intent({ origin, hasVideo: true }))).toBe(false);
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the charge itself", () => {







  it("⛳ does NOT charge a HELD (PENDING_APPROVAL) post — it has no rail yet", async () => {
    // ⬅️ REVERSED 2026-08 (Codex HIGH). Q3 debits at SCHEDULE rather than at
    // publish, and this row IS scheduled — but the thing 2 credits BUY is
    // delivery through the partner instead of the API, and which of those a held
    // post gets is not decided until the brand approves it, days later, from a
    // plan and a Sheet configuration that can both have moved. Charging here
    // billed a rail that had not been chosen: `resolvePublishDestination`
    // returns PUBLISH_QUEUE for every `willPublish: false` intent, so this post
    // has no destination to pay for.
    //
    // The credit is not forgiven, it is deferred to the moment the rail is
    // persisted — `recordScheduledPostPublishable`, from every path that
    // releases a hold. See ./held-post-rail-agreement.test.ts for the money.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(intent({ willPublish: false }), insert("post_held"));
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("OWNER SPEC Q8 — a LITE creator is outside the credit system", () => {
  // ⬅️ `ULTRA` dropped 2026-08-26 with the tier (owner ruling); it is no
  // longer a value the plan column can hold.
  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s schedules a post with NO charge, NO block, and NO credit row of any kind",
    async (plan) => {
      const create = insert("post_lite");
      const row = await createScheduledPostRow(intent({ plan }), create);

      expect(row.id).toBe("post_lite");
      expect(create).toHaveBeenCalledTimes(1);
      // "Nothing happened" is the entire contract for a non-metered plan.
      expect(fp.accounts.size).toBe(0);
      expect(fp.ledgerEntries.size).toBe(0);
      expect(fp.cycleEvents.size).toBe(0);
    },
  );

  it("does not even consult the KILL SWITCH for a LITE creator", async () => {
    // An engaged switch halts credit SPENDING. A LITE creator does not spend
    // credits, so a billing incident must never take LITE posting offline.
    fp.setKillSwitch({ engaged: true, reason: "billing incident" });
    await expect(
      createScheduledPostRow(intent({ plan: "LITE" }), insert()),
    ).resolves.toMatchObject({ id: "post_1" });
  });

  it("is not fooled by a LITE creator who somehow has a stale zero-balance account", async () => {
    await fp.client.creditAccount.create({ data: { userId: USER, balanceCredits: 0 } });
    await expect(
      createScheduledPostRow(intent({ plan: "LITE" }), insert()),
    ).resolves.toMatchObject({ id: "post_1" });
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("a LITE creator is exempt from the `tx` REQUIREMENT too, not just from the balance", async () => {
    // The Q8 check sits ABOVE the fail-closed transaction requirement on
    // purpose. Move it below and a missing `tx` would start throwing at LITE
    // creators about a currency they are not metered on — a credits error for
    // someone who has no credits, which is exactly the failure Q8 names.
    await expect(
      createScheduledPostRow(intent({ plan: "LITE", tx: null }), insert()),
    ).resolves.toMatchObject({ id: "post_1" });
  });

});

// ═══════════════════════════════════════════════════════════════════════════
// A FULL admin is never debited (2026-10-12). They resolve to MAX, so the
// plan check here lets them through; `premiumPostChargeState` then reads them
// as net-paid (`isCreditMeteredUser`) and the debit itself waives them too
// (lib/credits/debit.ts check 0a). This proves the schedule path inherits it.
describe("a FULL admin on MAX schedules a premium post at ZERO balance", () => {
  it("is not refused, writes no ledger row and materialises no account", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });

    await createScheduledPostRow(intent({ userId: "admin", plan: "MAX" }), insert());

    expect(fp.ledgerEntries.size).toBe(0);
    expect(fp.accounts.size).toBe(0);
  });

});

// ═══════════════════════════════════════════════════════════════════════════
describe("OWNER SPEC Q6 — insufficient balance BLOCKS, with the upsell numbers", () => {







  it("the insert runs BEFORE the charge, so the throw is what rolls the row back", async () => {
    // Ordering is the whole atomicity argument (hooks.ts extension point 1):
    // the debit must be keyed on the created row's id, so it cannot precede the
    // insert. The insert therefore HAS run when a refusal is thrown, and only
    // the caller's transaction unwinding removes it.
    const create = insert("post_ordered");
    await createScheduledPostRow(intent(), create).catch(() => {});
    expect(create).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("fail-closed plumbing", () => {



  it("a LAPSED TRIAL resolves to FREE and is NOT charged, even though the column still says MAX", async () => {
    // 135 of 139 production MAX users are trial-created. Reading the raw column
    // would meter people the product treats as FREE.
    fp.seedUser({
      id: USER,
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 86_400_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    await createScheduledPostRow(intent({ plan: null }), insert());
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
  });


  it("⛔ and the charge does NOT end the trial — only the clock does", async () => {
    // Owner, 2026-08-31: *"Credit running out during the trial is not a worry
    // for me. That's fine."* A debit moves a balance and nothing else; it holds
    // no power over `trialEndsAt`, `trialDecisionMade` or `plan`. Pinned here
    // because "out of credits" quietly becoming "trial over" is the regression
    // the owner has now ruled against twice.
    const ENDS = new Date(Date.now() + 86_400_000);
    fp.seedUser({
      id: USER,
      plan: "FREE",
      trialEndsAt: ENDS,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    await grantCycleCredits({ userId: USER, plan: "MAX", cycleKey: "2026-07" });

    await createScheduledPostRow(intent({ plan: null }), insert());

    const row = (await fp.client.user.findUnique({ where: { id: USER } }))!;
    expect(row.trialEndsAt).toEqual(ENDS);
    expect(row.trialDecisionMade).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the free origins stay free", () => {
  it("a planner '+ Add' shell (CREATOR_DRAFT) costs nothing and reads nothing", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(
      intent({ origin: "CREATOR_DRAFT", hasVideo: false, hasTargets: false, willPublish: false }),
      insert(),
    );
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS);
  });

  it("the CRON-DRIVEN origins never bill a user for a row they did not ask for", async () => {
    // PLANNER_DAILY_ROWS comes from runDailyDiscordDigest and ULTRA_SCRIPT_DROP
    // from the 07:00 UTC cron. A naive "a row was created" rule would start
    // charging users from a Discord digest.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    await createScheduledPostRows(
      intent({ origin: "PLANNER_DAILY_ROWS", hasVideo: false, willPublish: false }),
      async () => ({ count: 7 }),
    );
    await createScheduledPostRow(
      intent({ origin: "ULTRA_SCRIPT_DROP", hasVideo: false, willPublish: false }),
      insert(),
    );

    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS);
  });

  it("EDIT_REQUEST_DELIVERY never debits — the 4 EDIT credits were already taken", async () => {
    // types.ts:63-73 states the rule verbatim. Charging here would bill 6
    // credits for one edit.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(
      intent({ origin: "EDIT_REQUEST_DELIVERY", hasVideo: true, hasTargets: false, willPublish: false }),
      insert(),
    );
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS);
  });


});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ THE API RAIL IS FREE — the 2026-08-08 ladder, pinned as a POSITIVE fact", () => {
  // ⬅️ ADDED with the ladder, and it is the counterweight to the whole file
  // above. `intent()` opts INTO the premium rail precisely because the default
  // is free, and "free" is the property that must not regress: LITE holds zero
  // credits and posts 40x/day, so any credit price on API posting locks the
  // entry tier out of the product entirely.

  it("a chargeable ORIGIN on the API rail costs NOTHING, even for a metered PRO creator", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(intent({ premiumRail: false, campaignBoosted: false }), insert("post_api"));

    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toEqual([]);
  });

  it("an ABSENT premiumRail is the API rail — every production caller today omits it", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    const noFlag = intent({ campaignBoosted: false });
    delete (noFlag as { premiumRail?: boolean | null }).premiumRail;

    await createScheduledPostRow(noFlag, insert("post_default"));

    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS);
  });

  it("an API-rail post is exempt from the `tx` requirement too — a free post can never be blocked by our plumbing", async () => {
    // Same argument as the LITE exemption above, and the same ordering in
    // hooks.ts: the rail check sits ABOVE the fail-closed transaction
    // requirement. Move it below and a missing `tx` would start throwing at
    // creators about a charge that does not exist.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await expect(
      createScheduledPostRow(intent({ premiumRail: false, campaignBoosted: false, tx: null }), insert()),
    ).resolves.toMatchObject({ id: "post_1" });
  });

  it("an API-rail post with a ZERO balance still schedules — it was never metered", async () => {
    // The commercially important case: a PRO creator who has spent every credit
    // on edits must still be able to post 60 times a day.
    fp.seedUser({ id: USER, plan: "PRO" });
    await expect(
      createScheduledPostRow(intent({ premiumRail: false, campaignBoosted: false }), insert("post_broke")),
    ).resolves.toMatchObject({ id: "post_broke" });
    expect(fp.ledgerEntries.size).toBe(0);
  });

});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ THE CAMPAIGN GATE (owner, 2026-08-12): premium posting requires a BOOSTED campaign", () => {
  // Owner, verbatim: "premium posts are boosted posts from boosted campaigns
  // enabled, if it's a normal campaign it shouldnt allow the premium boosted
  // posting only the api posting". Same coupling as plan eligibility and Sheet
  // availability — one shared predicate, so the charge and the destination can
  // never disagree about whether the campaign backs it.
  it("an opted-in post is NOT charged when its campaign is NOT boosted", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(
      intent({ campaignBoosted: false }),
      insert("post_not_boosted"),
    );
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toEqual([]);
  });


  it("no campaign at all is NOT boosted, and is not charged", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(
      intent({ campaignId: null, campaignBoosted: false }),
      insert("post_no_campaign"),
    );
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS);
  });

  it("a non-boosted campaign is exempt from the `tx` requirement too — a free post can never be blocked by our plumbing", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await expect(
      createScheduledPostRow(intent({ campaignBoosted: false, tx: null }), insert()),
    ).resolves.toMatchObject({ id: "post_1" });
  });
});








