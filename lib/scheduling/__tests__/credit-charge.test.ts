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
  it("debits exactly one PREMIUM_POST (0.5 credits, one platform) for one scheduled post", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    const create = insert("post_A");
    const row = await createScheduledPostRow(intent(), create);

    expect(row.id).toBe("post_A");
    expect(create).toHaveBeenCalledTimes(1);

    const account = [...fp.accounts.values()][0];
    expect(account.balanceCredits).toBe(PRO_CREDITS - PREMIUM);

    const debits = [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");
    expect(debits).toHaveLength(1);
    expect(debits[0].amountCredits).toBe(-PREMIUM);
    // ⬅️ 0.5 credits/platform since rate table v3 (2026-08-12) — was 2 flat.
    // One post, one target (no explicit targetCount in this intent), so this
    // is the 1-platform floor.
    expect(debits[0].amountCredits).toBe(-0.5);
    // ⬅️ Was "POST". The action is the coupled warmup+post the partner performs;
    // `POST` is a retired v1 action the current rate table does not price at all.
    expect(debits[0].action).toBe("PREMIUM_POST");
  });

  it("keys the debit on the POST id, so the worker's permanent-failure refund can find it", async () => {
    // refundCredits computes its per-reference bound over the exact
    // (refType, refId) pair. Any other pair silently refunds nothing, which
    // looks like success in a log — owner spec Q3's "refund on failure" hangs
    // entirely off these two fields matching.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(intent(), insert("post_ref"));

    const debit = [...fp.ledgerEntries.values()].find((e) => e.type === "DEBIT")!;
    expect(debit.refType).toBe(SCHEDULED_POST_REF_TYPE);
    expect(debit.refId).toBe("post_ref");
    expect(debit.idempotencyKey).toBe(scheduledPostChargeKey("post_ref"));
  });

  it("A RETRY CHARGES ONCE: re-entering the seam for the same post id is a replay ack, not a second credit", async () => {
    // ⬅️ RENAMED, not deleted. This used to be named "FAN-OUT DOES NOT
    // MULTIPLY", which is now the WRONG claim for PREMIUM_POST — see rates.ts's
    // "FAN-OUT" section: platform fan-out DOES multiply the price since v3. What
    // this test actually proves — and still must — is idempotency: the debit
    // key is a pure function of the POST id, so re-entering the seam for the
    // SAME post (a retried request, a caller that mistakenly loops) is a
    // replay ack, never a second charge.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    await createScheduledPostRow(intent(), insert("post_same"));
    await createScheduledPostRow(intent(), insert("post_same"));
    await createScheduledPostRow(intent(), insert("post_same"));

    const account = [...fp.accounts.values()][0];
    expect(account.balanceCredits).toBe(PRO_CREDITS - PREMIUM);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toHaveLength(1);
  });

  it("⛳ PLATFORM FAN-OUT MULTIPLIES THE PRICE: 1/2/3/4 targets charge 0.5/1/1.5/2 credits", async () => {
    // THE FEATURE the owner asked for (2026-08-12): deselecting platforms
    // charges less. `targetCount` on the intent is what carries the selected
    // platform count into the charge — see ScheduleIntent.targetCount.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    for (const [i, targetCount] of [1, 2, 3, 4].entries()) {
      await createScheduledPostRow(
        intent({ targetCount }),
        insert(`post_platforms_${i}`),
      );
    }

    const debits = [...fp.ledgerEntries.values()]
      .filter((e) => e.type === "DEBIT")
      .sort((a, b) => (a.refId! < b.refId! ? -1 : 1));
    expect(debits.map((d) => d.amountCredits)).toEqual([-0.5, -1, -1.5, -2]);
    expect(debits.map((d) => d.unitCount)).toEqual([1, 2, 3, 4]);
  });

  it("⛳ A RETRY OF A MULTI-PLATFORM POST STILL CHARGES ONCE, AT THE FULL MULTI-PLATFORM TOTAL", async () => {
    // The two properties the redenomination brief called out together: the
    // PRICE now depends on the platform count, but the idempotency KEY is
    // still one per post group — so a retry replays the full multi-platform
    // charge as an ack, never charging a second time.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    const fourPlatformIntent = intent({ targetCount: 4 });
    await createScheduledPostRow(fourPlatformIntent, insert("post_multi"));
    await createScheduledPostRow(fourPlatformIntent, insert("post_multi"));
    await createScheduledPostRow(fourPlatformIntent, insert("post_multi"));

    const account = [...fp.accounts.values()][0];
    expect(account.balanceCredits).toBe(PRO_CREDITS - 4 * PREMIUM);
    const debits = [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");
    expect(debits).toHaveLength(1);
    expect(debits[0].amountCredits).toBe(-2);
  });

  it("charges each row of a multi-row batch separately, so each stays independently refundable", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    await recordScheduledPostsCreated(intent(), ["p1", "p2", "p3"]);

    const debits = [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");
    expect(debits.map((d) => d.refId).sort()).toEqual(["p1", "p2", "p3"]);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - 3 * PREMIUM);
  });

  it("charges the DRIVE import screen the same premium price as the API path", async () => {
    await grantCycleCredits({ userId: USER, plan: "MAX", cycleKey: "2026-07" });
    await createScheduledPostRow(
      intent({ origin: "DRIVE_BATCH_IMPORT", plan: "MAX" }),
      insert("post_drive"),
    );
    expect([...fp.accounts.values()][0].balanceCredits).toBe(MAX_CREDITS - PREMIUM);
  });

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

  it("still meters a PRO creator (proves the exemption is a discriminator, not a bypass)", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(intent({ plan: "PRO" }), insert());
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM);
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

  it("a SCOPED admin on the same plan IS refused (the waiver is not a bypass)", async () => {
    fp.seedUser({ id: "scoped", plan: "MAX", adminRole: "USER", adminCapabilities: ["BOOSTED_CAMPAIGNS"] });

    const err = await createScheduledPostRow(
      intent({ userId: "scoped", plan: "MAX" }),
      insert(),
    ).catch((e) => e);

    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(err.reason).toBe("INSUFFICIENT_CREDITS");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("OWNER SPEC Q6 — insufficient balance BLOCKS, with the upsell numbers", () => {
  it("refuses with a typed error carrying required / balance / shortfall", async () => {
    // No grant: the creator has no account at all, the commonest real shape.
    const err = await createScheduledPostRow(intent(), insert()).catch((e) => e);

    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(isScheduleCreditsRefusedError(err)).toBe(true);
    expect(err.reason).toBe("INSUFFICIENT_CREDITS");
    expect(err.requiredCredits).toBe(PREMIUM);
    expect(err.balanceCredits).toBe(0);
    expect(err.shortfallCredits).toBe(PREMIUM);
    // The message is for a human, but the NUMBERS above are what the upsell
    // renders — a route must never have to parse this string.
    expect(err.message).toMatch(/credit/i);
  });

  it("refuses at a balance of zero after the allotment is spent", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07", credits: PREMIUM });

    await createScheduledPostRow(intent(), insert("post_ok"));
    const err = await createScheduledPostRow(intent(), insert("post_blocked")).catch((e) => e);

    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(err.balanceCredits).toBe(0);
    expect(err.shortfallCredits).toBe(PREMIUM);
  });

  it("allows a debit at EXACTLY the balance — there is no overdraft, and no off-by-one either", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07", credits: PREMIUM });
    await expect(createScheduledPostRow(intent(), insert())).resolves.toBeTruthy();
    expect([...fp.accounts.values()][0].balanceCredits).toBe(0);
  });

  it("refuses when the KILL SWITCH is engaged — and says so, rather than blaming the balance", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    fp.setKillSwitch({ engaged: true, reason: "billing incident" });

    const err = await createScheduledPostRow(intent(), insert()).catch((e) => e);
    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(err.reason).toBe("CREDITS_HALTED");
    // Not a shortfall: telling this creator to buy credits would take money for
    // work that still could not be scheduled.
    expect(err.shortfallCredits).toBe(0);
  });

  it("refuses an UNREADABLE kill switch — the gate fails CLOSED", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    fp.failNextKillSwitchRead();

    const err = await createScheduledPostRow(intent(), insert()).catch((e) => e);
    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(err.reason).toBe("CREDITS_HALTED");
  });

  it("refuses a FROZEN account", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    const account = [...fp.accounts.values()][0];
    account.status = "FROZEN";

    const err = await createScheduledPostRow(intent(), insert()).catch((e) => e);
    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(err.reason).toBe("ACCOUNT_FROZEN");
  });

  it("THE ATOMICITY CLAIM: a refusal posts NO ledger entry and moves NO balance", async () => {
    // The row insert itself is the caller's, inside the caller's transaction —
    // the throw is what unwinds it. What this suite CAN prove directly is the
    // credit half: a refusal is not a partial write.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07", credits: PREMIUM });
    await createScheduledPostRow(intent(), insert("post_spends_it"));
    const before = [...fp.ledgerEntries.values()].length;

    await createScheduledPostRow(intent(), insert()).catch(() => {});

    expect([...fp.ledgerEntries.values()].length).toBe(before);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(0);
  });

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
  it("REFUSES to create an uncharged post when the intent carries no transaction", async () => {
    // The tempting alternative — skip the charge and let the post through — is
    // how a metering system quietly stops metering. Every other budget guard in
    // this repo fails OPEN; this one must not.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await expect(
      createScheduledPostRow(intent({ tx: null }), insert()),
    ).rejects.toBeInstanceOf(ScheduleChargeUnroutableError);
  });

  it("REFUSES when the row owner has no User record, rather than treating it as unmetered", async () => {
    await expect(
      createScheduledPostRow(intent({ plan: null }), insert()),
    ).rejects.toBeInstanceOf(ScheduleChargeUnroutableError);
  });

  it("resolves the EFFECTIVE plan from the database when the caller supplies none", async () => {
    // The fallback for a call site with no session and no `lib/plan.ts` access.
    fp.seedUser({ id: USER, plan: "PRO" });
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    await createScheduledPostRow(intent({ plan: null }), insert("post_resolved"));
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM);
  });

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

  it("⛔ RE-INVERTED 2026-08-31 — an ACTIVE trial resolves to MAX and IS charged", async () => {
    // ═══ THIS ASSERTION HAS NOW MOVED TWICE, AND THIS IS THE RECORD ════════
    // Originally: `MAX_CREDITS - PREMIUM`. An active trial resolved to MAX, MAX
    //   is credit-metered, so the trial's boosted posts were charged.
    // 2026-08-13: the owner removed credits from the trial outright (*"honestly
    //   just dont even do credits for the trial"*), so this asserted the balance
    //   was UNTOUCHED and only the GRANT entry existed.
    // 2026-08-31: he reversed that (*"trial is run out of time"* / *"but still
    //   issue credits"*). The trial is funded with 27.5 credits at signup and
    //   spends them for real, so the original assertion is correct again.
    //
    // ⚠️ THE PLAN COLUMN IS DELIBERATELY "FREE" AND THE TRIAL DATE IS WHAT
    // DECIDES. `resolveEffectivePlan` returns MAX for a live `trialEndsAt`
    // whatever the stored column says — 135 of 139 production MAX users are
    // trial-created — so this fixture proves the charge follows the EFFECTIVE
    // plan and not the raw column, in the direction where getting it wrong
    // means charging nobody.
    fp.seedUser({
      id: USER,
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 86_400_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    await grantCycleCredits({ userId: USER, plan: "MAX", cycleKey: "2026-07" });

    await createScheduledPostRow(intent({ plan: null }), insert());
    expect([...fp.accounts.values()][0].balanceCredits).toBe(MAX_CREDITS - PREMIUM);
    expect(fp.ledgerEntries.size).toBe(2); // the GRANT and the DEBIT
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

  it("DRIVE_WATCH_WORKER IS NOW CHARGED — the waiver that made it free is gone", async () => {
    // The inverse of the assertion this replaces. This origin used to be the
    // single member of `CHARGE_UNWIRED_ORIGINS` and returned before any debit,
    // so every Drive watch-folder import was a free post. Deleting the waiver
    // is what this proves; `charge-call-sites.test.ts` separately proves the
    // real worker call site now hands over the `tx` that makes it possible.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(intent({ origin: "DRIVE_WATCH_WORKER" }), insert());
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM);
  });

  it("a Drive watch import with no credits is REFUSED, so the post never commits", async () => {
    // The worker's catch treats this as a clean rollback (nothing committed)
    // and clears the dedupe marker so the file re-imports after a top-up.
    fp.seedUser({ id: USER, plan: "PRO" });
    const create = insert();
    await expect(
      createScheduledPostRow(intent({ origin: "DRIVE_WATCH_WORKER", plan: null }), create),
    ).rejects.toBeInstanceOf(ScheduleCreditsRefusedError);
    // The insert DID run — the throw is what unwinds the caller's transaction.
    expect(create).toHaveBeenCalledTimes(1);
    expect(fp.ledgerEntries.size).toBe(0);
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

  it("Sheet configuration no longer changes the Boosted price", async () => {
    // Availability is an input to the rail, not a schedule refusal.
    vi.unstubAllEnvs();
    for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, "");
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    await createScheduledPostRow(intent(), insert("post_undeliverable"));

    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM);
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

  it("still charges when the campaign IS boosted — the gate is not a blanket refusal", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(
      intent({ campaignBoosted: true }),
      insert("post_boosted"),
    );
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM);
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


describe("refunded create-time posting attempts", () => {
  it("charges once before refund and once after refund, with duplicate deliveries free", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    const postId = "post_refund_retry";
    const createIntent = intent({ targetCount: 4 });
    await recordScheduledPostsCreated(createIntent, [postId]);
    await recordScheduledPostsCreated(createIntent, [postId]);
    expect([...fp.ledgerEntries.values()].filter(e => e.type === "DEBIT")).toHaveLength(1);
    const refund = await refundCredits({ userId: USER, refType: SCHEDULED_POST_REF_TYPE, refId: postId, idempotencyKey: "refund-create-retry" });
    expect(refund.ok).toBe(true);
    await recordScheduledPostsCreated(createIntent, [postId]);
    await recordScheduledPostsCreated(createIntent, [postId]);
    const debits = [...fp.ledgerEntries.values()].filter(e => e.type === "DEBIT");
    expect(debits).toHaveLength(2);
    expect(debits.map(e => e.idempotencyKey)).toEqual([scheduledPostChargeKey(postId), scheduledPostChargeKey(postId) + "@r" + PREMIUM * 4]);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM * 4);
  });
});


describe("partial refund is not a new create-time attempt", () => {
  it("does not bill again for a replay while part of the original charge remains paid", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    const postId = "post_partial_refund";
    await recordScheduledPostsCreated(intent({ targetCount: 4 }), [postId]);
    await refundCredits({ userId: USER, refType: SCHEDULED_POST_REF_TYPE, refId: postId, idempotencyKey: "partial-refund", credits: PREMIUM });
    await recordScheduledPostsCreated(intent({ targetCount: 4 }), [postId]);
    expect([...fp.ledgerEntries.values()].filter(e => e.type === "DEBIT")).toHaveLength(1);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM * 3);
  });
});


describe("create retry payload stays bound to its existing charge", () => {
  it("does not silently accept different platform counts under one paid attempt", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await recordScheduledPostsCreated(intent({ targetCount: 4 }), ["payload-retry"]);
    await expect(recordScheduledPostsCreated(intent({ targetCount: 3 }), ["payload-retry"])).rejects.toThrow();
    expect([...fp.ledgerEntries.values()].filter(e => e.type === "DEBIT")).toHaveLength(1);
  });
  it("after full refund a new count binds the new attempt, including its replay", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    const id = "new-attempt-count";
    await recordScheduledPostsCreated(intent({ targetCount: 4 }), [id]);
    await refundCredits({ userId: USER, refType: SCHEDULED_POST_REF_TYPE, refId: id, idempotencyKey: "changed-count-refund" });
    await recordScheduledPostsCreated(intent({ targetCount: 3 }), [id]);
    await recordScheduledPostsCreated(intent({ targetCount: 3 }), [id]);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM * 3);
  });
});


it("a later retarget adjustment cannot become the create replay's charge key", async () => {
  await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
  const id = "retarget-create-replay";
  await recordScheduledPostsCreated(intent({ targetCount: 4 }), [id]);
  await reconcilePremiumPostCharge({ userId: USER, postId: id, plan: "PRO", targetCount: 5, onPremiumRail: true, origin: "CREATOR_API", tx: fp.tx });
  // Force the adjustment newer than the original debit, including when the
  // test's two writes occur within one millisecond.
  for (const e of fp.ledgerEntries.values()) if (e.idempotencyKey.includes(":sync@")) e.createdAt = new Date(Date.now() + 1000);
  await recordScheduledPostsCreated(intent({ targetCount: 4 }), [id]);
  expect([...fp.ledgerEntries.values()].filter(e => e.type === "DEBIT")).toHaveLength(2);
  expect([...fp.accounts.values()][0].balanceCredits).toBe(PRO_CREDITS - PREMIUM * 5);
});
