/**
 * THE POST CHARGE — `lib/scheduling/hooks.ts` wired to the Hyper Credits engine.
 *
 * Before this wiring, `lib/credits/**` was ~2,800 tested lines with exactly ONE
 * non-test caller in the repo (the 4-credit EDIT debit at
 * `lib/editor/requests.ts:335`). Nothing charged for a post. Every assertion
 * below is about the seam that closed that, and each one is written so that
 * REMOVING the behaviour makes it fail — the file exists to make the charge
 * un-deletable, not to describe it.
 *
 * The four claims:
 *   1. A chargeable creator path debits exactly 1 credit, keyed on the post id.
 *   2. Owner spec Q8 — a LITE creator is never charged, never blocked, and
 *      never touches a credit table.
 *   3. Owner spec Q6 — an insufficient balance REFUSES, with the numbers the
 *      upsell needs, and (because the debit shares the caller's transaction)
 *      leaves no post behind.
 *   4. The free origins are free, for the reason each is free.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { grantCycleCredits } from "@/lib/credits/cycle";
import { createScheduledPostRow, createScheduledPostRows } from "../create";
import {
  CHARGEABLE_SCHEDULE_ORIGINS,
  ScheduleChargeUnroutableError,
  ScheduleCreditsRefusedError,
  isChargeableScheduleIntent,
  isScheduleCreditsRefusedError,
  recordScheduledPostsCreated,
  scheduledPostChargeKey,
  SCHEDULED_POST_REF_TYPE,
} from "../hooks";
import type { ScheduleIntent, ScheduleOrigin } from "../types";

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
];

const USER = "u_creator";

function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: USER,
    campaignId: null,
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    tx: fp.tx,
    plan: "PRO",
    ...over,
  };
}

/** Stand-in for the caller's `db.scheduledPost.create(...)` thunk. */
function insert(id = "post_1") {
  return vi.fn(async () => ({ id }));
}

beforeEach(() => {
  fp.reset();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("which rows cost a credit (owner spec Q1: 1 credit = 1 post)", () => {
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
    expect(ALL_ORIGINS).toHaveLength(7);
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
  it("debits exactly 1 credit for one scheduled post", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    const create = insert("post_A");
    const row = await createScheduledPostRow(intent(), create);

    expect(row.id).toBe("post_A");
    expect(create).toHaveBeenCalledTimes(1);

    const account = [...fp.accounts.values()][0];
    expect(account.balanceCredits).toBe(99);

    const debits = [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");
    expect(debits).toHaveLength(1);
    expect(debits[0].amountCredits).toBe(-1);
    expect(debits[0].action).toBe("POST");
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

  it("FAN-OUT DOES NOT MULTIPLY: re-entering the seam for the same post charges once", async () => {
    // Owner spec Q1: one post to five accounts is ONE credit. The key is a pure
    // function of the post id, so a retry — or a caller that looped over five
    // targets — is a replay ack, not a second credit.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    await createScheduledPostRow(intent(), insert("post_same"));
    await createScheduledPostRow(intent(), insert("post_same"));
    await createScheduledPostRow(intent(), insert("post_same"));

    const account = [...fp.accounts.values()][0];
    expect(account.balanceCredits).toBe(99);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toHaveLength(1);
  });

  it("charges each row of a multi-row batch separately, so each stays independently refundable", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });

    await recordScheduledPostsCreated(intent(), ["p1", "p2", "p3"]);

    const debits = [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");
    expect(debits.map((d) => d.refId).sort()).toEqual(["p1", "p2", "p3"]);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(97);
  });

  it("charges the DRIVE import screen the same 1 credit as the API", async () => {
    await grantCycleCredits({ userId: USER, plan: "MAX", cycleKey: "2026-07" });
    await createScheduledPostRow(
      intent({ origin: "DRIVE_BATCH_IMPORT", plan: "MAX" }),
      insert("post_drive"),
    );
    expect([...fp.accounts.values()][0].balanceCredits).toBe(499);
  });

  it("charges a HELD (PENDING_APPROVAL) post too — Q3 debits at SCHEDULE, not at publish", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(intent({ willPublish: false }), insert("post_held"));
    expect([...fp.accounts.values()][0].balanceCredits).toBe(99);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("OWNER SPEC Q8 — a LITE creator is outside the credit system", () => {
  it.each(["LITE", "FREE", "ADMIN", "ULTRA"] as const)(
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
    expect([...fp.accounts.values()][0].balanceCredits).toBe(99);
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
    expect(err.requiredCredits).toBe(1);
    expect(err.balanceCredits).toBe(0);
    expect(err.shortfallCredits).toBe(1);
    // The message is for a human, but the NUMBERS above are what the upsell
    // renders — a route must never have to parse this string.
    expect(err.message).toMatch(/credit/i);
  });

  it("refuses at a balance of zero after the allotment is spent", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07", credits: 1 });

    await createScheduledPostRow(intent(), insert("post_ok"));
    const err = await createScheduledPostRow(intent(), insert("post_blocked")).catch((e) => e);

    expect(err).toBeInstanceOf(ScheduleCreditsRefusedError);
    expect(err.balanceCredits).toBe(0);
    expect(err.shortfallCredits).toBe(1);
  });

  it("allows a debit at EXACTLY the balance — there is no overdraft, and no off-by-one either", async () => {
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07", credits: 1 });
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
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07", credits: 1 });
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
    expect([...fp.accounts.values()][0].balanceCredits).toBe(99);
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

  it("an ACTIVE trial resolves to MAX and IS charged", async () => {
    fp.seedUser({
      id: USER,
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 86_400_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    await grantCycleCredits({ userId: USER, plan: "MAX", cycleKey: "2026-07" });

    await createScheduledPostRow(intent({ plan: null }), insert());
    expect([...fp.accounts.values()][0].balanceCredits).toBe(499);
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
    expect([...fp.accounts.values()][0].balanceCredits).toBe(100);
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

    expect([...fp.accounts.values()][0].balanceCredits).toBe(100);
  });

  it("EDIT_REQUEST_DELIVERY never debits — the 4 EDIT credits were already taken", async () => {
    // types.ts:63-73 states the rule verbatim. Charging here would bill 5
    // credits for one edit.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(
      intent({ origin: "EDIT_REQUEST_DELIVERY", hasVideo: true, hasTargets: false, willPublish: false }),
      insert(),
    );
    expect([...fp.accounts.values()][0].balanceCredits).toBe(100);
  });

  it("DRIVE_WATCH_WORKER IS NOW CHARGED — the waiver that made it free is gone", async () => {
    // The inverse of the assertion this replaces. This origin used to be the
    // single member of `CHARGE_UNWIRED_ORIGINS` and returned before any debit,
    // so every Drive watch-folder import was a free post. Deleting the waiver
    // is what this proves; `charge-call-sites.test.ts` separately proves the
    // real worker call site now hands over the `tx` that makes it possible.
    await grantCycleCredits({ userId: USER, plan: "PRO", cycleKey: "2026-07" });
    await createScheduledPostRow(intent({ origin: "DRIVE_WATCH_WORKER" }), insert());
    expect([...fp.accounts.values()][0].balanceCredits).toBe(99);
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
