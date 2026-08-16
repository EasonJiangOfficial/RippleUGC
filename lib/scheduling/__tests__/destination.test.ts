/**
 * lib/scheduling/__tests__/destination.test.ts
 *
 * ═══ ⬅️ INVERTED 2026-08-08: THE RAIL IS PER-POST, NOT PER-TIER ════════════
 * This suite used to assert spec Q4 as a TOTAL FUNCTION FROM TIER TO
 * DESTINATION — "sheet replaces autoposting for pro and max plan / for lite it
 * uses postforme still" — i.e. being PRO meant every post handed off, always.
 *
 * The owner's pricing ladder replaced that: *"I keep the normal api posting for
 * all plans … then have OPTION to do the higher quality posting with warmup and
 * thats on the credit system"*. So the API rail is the DEFAULT for every plan
 * including PRO and MAX, and the Sheet handoff is the premium partner rail a
 * post OPTS IN to (`ScheduleIntent.premiumRail`) at 2 credits.
 *
 * ⚠️ THE ASSERTIONS WERE INVERTED, NOT DELETED, AND THE TIER TABLE IS STILL
 * TESTED — it just answers a different question now: **eligibility**. Each
 * "routes PRO to EXTERNAL_SHEET" case became a PAIR — opted-in PRO still hands
 * off, and default PRO does not — because dropping the first half would have
 * left the premium rail entirely unproven, and dropping the second would have
 * left the free default unproven. Both halves are load-bearing: the first is
 * ~$0.53/post of partner cost, the second is every post in the product today.
 *
 * Also pinned here: the trial trap, the only-what-would-publish rule, the
 * rollout gate, and the drift guard on the duplicated `effectivePlan`.
 *
 * `lib/plan/publish-routing.ts` is the predicate under test, reached through the
 * resolver rather than asserted directly, so "the routing table exists" and "the
 * routing table is what production consults" are the same assertion.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  resolvePublishDestination,
  effectivePlanForHandoff,
  HANDOFF_PLAN_SELECT,
  NOT_HANDED_OFF_WHERE,
} from "../destination";
import type { ScheduleIntent, ScheduleOrigin } from "../types";
// A TEST may import `@/lib/plan`; the LAYER may not (it pulls next/server +
// next-auth, which `./import-boundary.test.ts` enforces). That asymmetry is
// what makes the drift guard at the bottom of this file possible at all.
import { effectivePlan, EFFECTIVE_PLAN_SELECT } from "@/lib/plan";
import { PLAN_TIERS, planTierFromDb, type PlanTier } from "@/lib/plan-tiers";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { resolvePublishRouting } from "@/lib/plan/publish-routing";

/**
 * The V2 handoff ACTIVATES WITH ITS CONFIGURATION (see the rollout-gate comment
 * in ../destination.ts). Every test that expects EXTERNAL_SHEET must therefore
 * provision the Sheet variables; the un-provisioned case has its own block at
 * the bottom of this file, and it is the state of every real environment today.
 */
const SHEET_ENV: Record<string, string> = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
};

function provisionSheet(): void {
  for (const [k, v] of Object.entries(SHEET_ENV)) process.env[k] = v;
}
function unprovisionSheet(): void {
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
}

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
  provisionSheet();
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const ORIGINS: ScheduleOrigin[] = [
  "CREATOR_API",
  "CREATOR_DRAFT",
  "DRIVE_BATCH_IMPORT",
  "DRIVE_WATCH_WORKER",
  "ULTRA_SCRIPT_DROP",
  "PLANNER_DAILY_ROWS",
  "EDIT_REQUEST_DELIVERY",
  "BATCH_PLAN",
];

/**
 * The DEFAULT intent — API rail, because that is what every production caller
 * builds today (nothing sets `premiumRail`) and what the owner made the default
 * for every plan.
 */
function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: "user-1",
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    // ⬅️ 2026-08-12 — the campaign gate. Threaded so this file's PLAN/rail
    // assertions keep testing what they always tested, without silently
    // touching `client.campaign` (this file's `clientReturning` stubs only
    // `user`). The negative case and the DB-fallback path have their own
    // describe block below.
    campaignBoosted: true,
    ...over,
  };
}

/** A post that OPTED IN to the premium (partner) rail — the paid path. */
function premiumIntent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return intent({ premiumRail: true, ...over });
}

/** A settled, non-trial account on `plan` — the simple case. */
function settledUser(plan: PlanTier) {
  return {
    plan,
    trialEndsAt: null,
    stripeSubscriptionId: "sub_live",
    trialDecisionMade: true,
  };
}

/** A `user.findUnique` stub returning whatever row the test wants. */
function clientReturning(user: unknown) {
  const findUnique = vi.fn().mockResolvedValue(user);
  return { client: { user: { findUnique } } as never, findUnique };
}

describe("resolvePublishDestination — the tier split is ELIGIBILITY, and the rail is a per-post CHOICE", () => {
  it.each([
    // An OPTED-IN post from an eligible tier is the ONLY thing that reaches the
    // partner. Each of these costs the owner ~$0.53 and the creator 2 credits.
    ["PRO", "EXTERNAL_SHEET"],
    ["MAX", "EXTERNAL_SHEET"],
    // Owner 2026-08-08: "lite is only limited to api posting". LITE also holds
    // zero credits, so it could not pay for the rail even if it were offered.
    ["LITE", "PUBLISH_QUEUE"],
    // Not a V2 tier — lapsed trials / coaching accounts. Routing them to a
    // STAFF queue would commit staff and a paid partner to posting for
    // non-paying users.
    ["FREE", "PUBLISH_QUEUE"],
    // Operators keep an end-to-end testable publish path.
    ["ADMIN", "PUBLISH_QUEUE"],
  ] as const)("routes an OPTED-IN %s post to %s", async (plan, expected) => {
    const { client } = clientReturning(settledUser(plan));
    await expect(
      resolvePublishDestination(premiumIntent(), client),
    ).resolves.toBe(expected);
  });

  it.each(PLAN_TIERS)(
    "⛳ routes a DEFAULT (non-opted-in) %s post to the API rail — every tier, no exceptions",
    async (plan) => {
      // ⬅️ THE OTHER HALF OF THE INVERSION, and the one that matters most in
      // production: nothing sets `premiumRail` today, so THIS is what every
      // post in the product does. If PRO/MAX ever silently returned to
      // EXTERNAL_SHEET by tier, every one of their posts would go to the
      // partner at ~$0.53 — and, since the API rail is not credit-metered, would
      // do so for FREE. Derived from PLAN_TIERS so a new tier cannot be added
      // without answering this.
      const { client } = clientReturning(settledUser(plan));
      await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
        "PUBLISH_QUEUE",
      );
    },
  );

  it("an ABSENT premiumRail is the API rail — `undefined` is not 'maybe'", async () => {
    const { client } = clientReturning(settledUser("PRO"));
    const noFlag = intent();
    expect(noFlag).not.toHaveProperty("premiumRail");
    await expect(resolvePublishDestination(noFlag, client)).resolves.toBe(
      "PUBLISH_QUEUE",
    );
  });

  it("an INELIGIBLE tier that asks for the premium rail is DOWNGRADED, never refused", async () => {
    // Fail-safe direction: the post still publishes (LITE's whole product is
    // API posting), nobody is charged for a rail they cannot use, and no free
    // work reaches the partner. A throw here would turn a stray flag into a
    // failed schedule for a paying customer.
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      const { client } = clientReturning(settledUser(plan));
      await expect(
        resolvePublishDestination(premiumIntent(), client),
      ).resolves.toBe("PUBLISH_QUEUE");
    }
  });

  /**
   * Spec Q17 deleted ULTRA, which used to have its own row above (it routed to
   * EXTERNAL_SHEET, "folded into MAX (Q5) and already staff-fulfilled in its own
   * right"). The ROUTING it asserted is preserved rather than dropped: a residual
   * ULTRA row narrows to MAX at the DB boundary, and MAX routes to EXTERNAL_SHEET
   * — so the destination for those users is byte-identical, by construction.
   */
  it("a residual ULTRA row still lands on EXTERNAL_SHEET, via the MAX fold", async () => {
    expect(planTierFromDb("ULTRA")).toBe("MAX");
    const { client } = clientReturning(settledUser(planTierFromDb("ULTRA")));
    await expect(
      resolvePublishDestination(premiumIntent(), client),
    ).resolves.toBe("EXTERNAL_SHEET");
  });

  it("covers EVERY tier in PLAN_TIERS — no tier is left undecided", async () => {
    // Adding a tier to the Plan enum without deciding its routing must not slip
    // through as an untested case.
    for (const plan of PLAN_TIERS) {
      const { client } = clientReturning(settledUser(plan));
      const got = await resolvePublishDestination(premiumIntent(), client);
      expect(["PUBLISH_QUEUE", "EXTERNAL_SHEET"]).toContain(got);
    }
  });

  // ⚠️ INVERTED FIXTURE, ASSERTION KEPT (2026-08-15). Was triggered by a past
  // `trialEndsAt` alone. Owner ruling: the trial ends on 5 posted videos, not
  // a date — `HandoffPlanUser` declares no post-count column, but the object
  // this suite hands the mocked `findUnique` is untyped at the call site, so
  // it can still carry `trialPostsPublished` and have `needsTrialDecision`
  // read it at runtime. Using that (shape a) keeps the ORIGINAL scenario this
  // test protects — "a finished trial storing MAX is not handed off" — true
  // under the new trigger, instead of flipping to a claim the code can't back.
  it("reads the EFFECTIVE plan, so a FINISHED TRIAL (5 posts spent) storing MAX is NOT handed off", async () => {
    // THE TRAP. 135 of production's 139 MAX rows are trial-created. A finished
    // trial still STORES `MAX` while resolving to FREE, so keying off the raw
    // column would route a non-paying user's posts into the paid staff queue —
    // Ripple staff manually posting for free-riders.
    const { client } = clientReturning({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      trialPostsPublished: 5,
    });
    await expect(
      resolvePublishDestination(premiumIntent(), client),
    ).resolves.toBe("PUBLISH_QUEUE");
  });

  it("an ACTIVE trial resolves to MAX and IS handed off when it opts in", async () => {
    const { client } = clientReturning({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    await expect(
      resolvePublishDestination(premiumIntent(), client),
    ).resolves.toBe("EXTERNAL_SHEET");
  });

  it("selects exactly the four EFFECTIVE_PLAN_SELECT columns", async () => {
    const { client, findUnique } = clientReturning(settledUser("PRO"));
    await resolvePublishDestination(intent({ userId: "u-42" }), client);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "u-42" },
      select: HANDOFF_PLAN_SELECT,
    });
  });
});

describe("resolvePublishDestination — only diverts what would actually publish", () => {
  it("never diverts a row that is not being enqueued for publish", async () => {
    // Planner shells, script drops, grid slots, PENDING_APPROVAL holds and
    // edit-request deliveries are not being published by THIS operation.
    // Marking them would put empty rows in front of staff and permanently
    // sweep-exclude a post the creator has not finished.
    for (const origin of ORIGINS) {
      const { client } = clientReturning(settledUser("MAX"));
      await expect(
        resolvePublishDestination(intent({ origin, willPublish: false }), client),
      ).resolves.toBe("PUBLISH_QUEUE");
    }
  });

  it("never diverts a videoless row", async () => {
    const { client } = clientReturning(settledUser("MAX"));
    await expect(
      resolvePublishDestination(intent({ hasVideo: false }), client),
    ).resolves.toBe("PUBLISH_QUEUE");
  });

  it("does not even READ the user for a row it cannot divert", async () => {
    // Cheap, but the point is stronger than performance: the planner writes a
    // lot of shells, and a plan read per shell would put this seam on a hot
    // path it has no business being on.
    const { client, findUnique } = clientReturning(settledUser("MAX"));
    await resolvePublishDestination(intent({ willPublish: false }), client);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("diverts an OPTED-IN PRO/MAX row for EVERY origin that does publish with a video", async () => {
    for (const origin of ORIGINS) {
      const { client } = clientReturning(settledUser("PRO"));
      await expect(
        resolvePublishDestination(premiumIntent({ origin }), client),
      ).resolves.toBe("EXTERNAL_SHEET");
    }
  });

  it("FAILS SAFE to the publish queue when the owner cannot be read", async () => {
    // Unreachable in practice (`userId` is a non-null FK with onDelete: Cascade),
    // but the safe direction for an unknown owner is today's behaviour, not
    // "mark it handed off to a queue nobody is watching".
    const { client } = clientReturning(null);
    await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
      "PUBLISH_QUEUE",
    );
  });
});

/**
 * ═══ THE ROLLOUT GATE ═════════════════════════════════════════════════════
 * Spec Q4 records that Google Sheets access is entirely new to this repo: no
 * `spreadsheets` scope is consented, no service account exists, and the four
 * handoff variables are set NOWHERE. So "unconfigured" is the state of every
 * environment this change will land in, and if that state routed posts to a
 * Sheet that does not exist, merging Q4 would take scheduling away from all 140
 * PRO/MAX users at once with no staff queue receiving the work.
 *
 * The handoff therefore ACTIVATES WITH ITS CONFIGURATION.
 */
describe("resolvePublishDestination — activation is gated on the Sheet existing", () => {
  it("falls back to the publish queue for an OPTED-IN PRO/MAX post when the Sheet is NOT configured", async () => {
    unprovisionSheet();
    // (Q17: the ULTRA arm folded into MAX — see the tier-split describe above.)
    for (const plan of ["PRO", "MAX"] as const) {
      const { client } = clientReturning(settledUser(plan));
      await expect(
        resolvePublishDestination(premiumIntent(), client),
      ).resolves.toBe("PUBLISH_QUEUE");
    }
  });

  it("⛳ AND THE CHARGE FOLLOWS IT — availability is an input to the rail, not a layer above it", async () => {
    // ⬅️ ADDED 2026-08-08. `lib/scheduling/hooks.ts` charges 2 PREMIUM_POST
    // credits by calling the SAME `resolvePublishRouting` with the SAME three
    // inputs. If availability were checked only here, the charge would still
    // see "PREMIUM" and the creator would pay for a partner post that quietly
    // auto-published. This asserts the shared predicate agrees with what the
    // resolver above just did.
    unprovisionSheet();
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: true,
        premiumRailAvailable: false,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
    provisionSheet();
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("EXTERNAL_HANDOFF");
  });

  it("SAYS SO LOUDLY — the fallback is never silent", async () => {
    // This is the one case where a post the creator ASKED to send through the
    // partner auto-publishes instead. A silent fallback would make that
    // indistinguishable from the feature working, which is how an unprovisioned
    // integration stays unprovisioned.
    unprovisionSheet();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = clientReturning(settledUser("MAX"));
    await resolvePublishDestination(premiumIntent(), client);

    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toMatch(/WILL auto-publish/);
    // ⬅️ Was `/Q4/`. The warning now names what the creator actually loses —
    // the premium rail they asked for — rather than a spec question number.
    expect(message).toMatch(/PREMIUM/);
    // …and it must say the charge did NOT happen, or the reader cannot tell
    // whether to refund.
    expect(message).toMatch(/NOT charged/);
    for (const name of HANDOFF_SHEET_ENV_VARS) expect(message).toContain(name);
    warn.mockRestore();
  });

  it("stays silent for a tier that was never going to hand off", async () => {
    // A LITE user auto-publishing is the SPEC, not a degraded fallback. Warning
    // about it would bury the real signal under one line per LITE post.
    unprovisionSheet();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = clientReturning(settledUser("LITE"));
    await resolvePublishDestination(premiumIntent(), client);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("⛳ stays silent for a post that never ASKED for the partner rail", async () => {
    // ⬅️ ADDED 2026-08-08, and it is the case that matters operationally: no
    // production caller sets `premiumRail`, so without this condition the
    // unconfigured Sheet would log one warning per PRO/MAX post, forever, about
    // a rail nobody requested — burying the real signal completely.
    unprovisionSheet();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = clientReturning(settledUser("MAX"));
    await resolvePublishDestination(intent(), client);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("a PARTIALLY configured Sheet is NOT configured", async () => {
    // Three of four variables is not a working integration; routing on it would
    // hand posts to a writer guaranteed to fail.
    delete process.env.HANDOFF_SHEET_REFRESH_TOKEN;
    const { client } = clientReturning(settledUser("MAX"));
    await expect(
      resolvePublishDestination(premiumIntent(), client),
    ).resolves.toBe("PUBLISH_QUEUE");
  });

  it("activates the instant the Sheet IS configured — no deploy needed", async () => {
    unprovisionSheet();
    const { client: before } = clientReturning(settledUser("MAX"));
    expect(await resolvePublishDestination(premiumIntent(), before)).toBe(
      "PUBLISH_QUEUE",
    );

    provisionSheet();
    const { client: after } = clientReturning(settledUser("MAX"));
    expect(await resolvePublishDestination(premiumIntent(), after)).toBe(
      "EXTERNAL_SHEET",
    );
  });
});

describe("NOT_HANDED_OFF_WHERE — the shared sweep-exclusion fragment", () => {
  it("is `publishHandoff: null`, frozen, and written down exactly once", () => {
    expect(NOT_HANDED_OFF_WHERE).toEqual({ publishHandoff: null });
    expect(Object.isFrozen(NOT_HANDED_OFF_WHERE)).toBe(true);
  });
});

/**
 * ═══ DRIFT GUARD ══════════════════════════════════════════════════════════
 * `effectivePlanForHandoff` is a hand-copy of `effectivePlan` (lib/plan.ts),
 * duplicated ONLY because the scheduling layer may not import `@/lib/plan` —
 * it pulls `next/server` and `next-auth`, which the Railway worker cannot take.
 * A hand-copy with no guard silently rots; this is the guard.
 */
describe("effectivePlanForHandoff mirrors the real effectivePlan", () => {
  const REAL_NOW = Date.now();
  const PAST = new Date(REAL_NOW - 60_000);
  const FUTURE = new Date(REAL_NOW + 60 * 60 * 1000);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(REAL_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("agrees on the FULL plan × trial × subscription × decision matrix", () => {
    const divergences: string[] = [];
    for (const plan of PLAN_TIERS) {
      for (const trialEndsAt of [null, PAST, FUTURE]) {
        for (const stripeSubscriptionId of [null, "sub_live", "admin-override"]) {
          for (const trialDecisionMade of [true, false]) {
            const user = {
              plan,
              trialEndsAt,
              stripeSubscriptionId,
              trialDecisionMade,
            };
            const mine = effectivePlanForHandoff(user);
            const real = effectivePlan(user);
            if (mine !== real) {
              divergences.push(
                `plan=${plan} trialEndsAt=${trialEndsAt === null ? "null" : trialEndsAt === PAST ? "past" : "future"} ` +
                  `sub=${stripeSubscriptionId ?? "null"} decided=${trialDecisionMade}: ` +
                  `handoff=${mine} real=${real}`,
              );
            }
          }
        }
      }
    }
    expect(divergences, divergences.join("\n")).toEqual([]);
  });

  it("reads the SAME columns EFFECTIVE_PLAN_SELECT reads", () => {
    // A column added to the canonical select that this one misses would make
    // the copy read `undefined` and quietly answer a different question.
    expect(HANDOFF_PLAN_SELECT).toEqual(EFFECTIVE_PLAN_SELECT);
  });

  it("the matrix is not vacuous — it contains cases that differ BY plan", () => {
    // Sanity: a guard that compares two functions is worthless if every input
    // maps to the same answer.
    const outcomes = new Set(
      PLAN_TIERS.map((plan) => effectivePlanForHandoff(settledUser(plan))),
    );
    expect(outcomes.size).toBeGreaterThan(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ ONE DECISION, NOT THREE READS
// ═══════════════════════════════════════════════════════════════════════════
// The same routing predicate used to be answered from THREE independent reads
// of mutable state inside one request:
//
//   1. `POST /api/posts` charged creation from a `planUser` snapshot
//      (`plan: planUser ? effectivePlan(planUser) : null`);
//   2. the enqueue intent OMITTED `plan`, so the promotion seam
//      (`recordScheduledPostPublishable`) reloaded it;
//   3. `resolvePublishDestination` reloaded it AGAIN, and — because
//      `PublishDestinationIntent` was a `Pick` that left `plan` out — it could
//      not have been told the answer even if the caller had one.
//
// With stable inputs all three agree, which is why this never showed up as a
// silent downgrade. The bug is the INDEPENDENT MUTABLE READS. A plan or trial
// transition landing between them produces three distinct money failures:
//
//   · premium debit commits → destination resolves to the free API queue → the
//     creator paid 2 credits for a partner post that auto-published, NO REFUND;
//   · the charge seam sees an ineligible plan and skips the debit → a later
//     read sees eligible → the post goes to the PAID PARTNER RAIL, UNBILLED;
//   · a downstream failure after charging → `refundUnplaceableScheduledPost`
//     re-reads a downgraded plan → IT SKIPS THE REFUND.
//
// The fix is to carry ONE immutable decision through debit, destination and
// compensation. `plan` on the intent is that decision.
describe("⛳ the routing decision is resolved ONCE, not re-read per layer", () => {
  it("a plan on the intent DECIDES, and the database is never consulted", async () => {
    const { client, findUnique } = clientReturning(settledUser("FREE"));
    await expect(
      resolvePublishDestination(premiumIntent({ plan: "MAX" }), client),
    ).resolves.toBe("EXTERNAL_SHEET");
    // Not "it agreed with the row" — it never asked. An unasked question
    // cannot be answered differently the second time.
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("⛳ a downgrade landing AFTER the charge cannot split the decision", async () => {
    // The charge seam resolved MAX and debited 2 credits for the partner rail.
    // The trial then lapses. Re-reading here returns FREE → PUBLISH_QUEUE, and
    // the creator has paid for a rail they did not get with nothing to refund
    // them from — the first of the three failures above.
    const { client } = clientReturning(settledUser("FREE"));
    await expect(
      resolvePublishDestination(premiumIntent({ plan: "MAX" }), client),
    ).resolves.toBe("EXTERNAL_SHEET");
  });

  it("⛳ an UPGRADE landing after the charge cannot smuggle a post onto the paid rail", async () => {
    // The mirror failure, and the one that costs the OWNER rather than the
    // creator: the charge seam saw FREE and skipped the debit, so this read
    // must not then route the post to the paid partner rail unbilled.
    const { client } = clientReturning(settledUser("MAX"));
    await expect(
      resolvePublishDestination(premiumIntent({ plan: "FREE" }), client),
    ).resolves.toBe("PUBLISH_QUEUE");
  });

  it("reloads when the intent carries NO plan — the worker's documented fallback", async () => {
    // `worker/index.ts`'s Drive watch poller has no session and cannot import
    // `lib/plan.ts`. Resolving from the database is the fail-CLOSED option and
    // must stay reachable; see lib/credits/effective-plan.ts's header.
    const { client, findUnique } = clientReturning(settledUser("MAX"));
    await expect(
      resolvePublishDestination(premiumIntent(), client),
    ).resolves.toBe("EXTERNAL_SHEET");
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it("`plan: null` means NOT SUPPLIED, exactly as `intent.plan ?? load(…)` does in hooks.ts", async () => {
    // The two layers have to agree about the sentinel or a caller that passes
    // `planUser ? effectivePlan(planUser) : null` gets a charge resolved one
    // way and a destination resolved the other.
    const { client, findUnique } = clientReturning(settledUser("MAX"));
    await expect(
      resolvePublishDestination(premiumIntent({ plan: null }), client),
    ).resolves.toBe("EXTERNAL_SHEET");
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it("a threaded plan still respects the rollout gate and the opt-in", async () => {
    // Threading the decision must not become a way around the two checks that
    // are NOT about the plan. Unconfigured Sheet ⇒ API rail even for MAX.
    unprovisionSheet();
    const { client } = clientReturning(settledUser("MAX"));
    await expect(
      resolvePublishDestination(premiumIntent({ plan: "MAX" }), client),
    ).resolves.toBe("PUBLISH_QUEUE");
    provisionSheet();
    // …and a post that never opted in is the API rail regardless of tier.
    await expect(
      resolvePublishDestination(intent({ plan: "MAX" }), client),
    ).resolves.toBe("PUBLISH_QUEUE");
  });
});

describe("⛳ a THREADED plan and a RELOADED one resolve identically", () => {
  // Threading the decision is only safe if it is the same rule. The reload path
  // runs the raw column through `effectivePlanForHandoff`, which narrows the
  // `ULTRA` tombstone spec Q17 left in the Postgres enum down to MAX. A
  // threaded plan is the PRISMA enum too, so it must get the same narrowing —
  // otherwise an ULTRA row would land on a different rail depending only on
  // whether its caller happened to supply a plan.
  it("the ULTRA tombstone narrows to MAX on BOTH paths", async () => {
    const reloaded = clientReturning({
      plan: "ULTRA",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
    });
    await expect(
      resolvePublishDestination(premiumIntent(), reloaded.client),
    ).resolves.toBe("EXTERNAL_SHEET");
    expect(reloaded.findUnique).toHaveBeenCalledTimes(1);

    const threaded = clientReturning(null);
    await expect(
      resolvePublishDestination(
        // The Prisma enum is what `ScheduleIntent.plan` is typed as; `PlanTier`
        // is the narrowed form. This cast is the tombstone, deliberately.
        premiumIntent({ plan: "ULTRA" as never }),
        threaded.client,
      ),
    ).resolves.toBe("EXTERNAL_SHEET");
    // …and it got there WITHOUT a read, which is why `clientReturning(null)`
    // (a row that does not exist) is safe to hand it here.
    expect(threaded.findUnique).not.toHaveBeenCalled();
  });

  it.each(PLAN_TIERS)(
    "agree on %s — threaded and reloaded pick the same rail",
    async (tier) => {
      const reloaded = clientReturning(settledUser(tier));
      const viaReload = await resolvePublishDestination(
        premiumIntent(),
        reloaded.client,
      );
      const threaded = clientReturning(settledUser(tier));
      const viaThread = await resolvePublishDestination(
        premiumIntent({ plan: tier }),
        threaded.client,
      );
      expect(viaThread).toBe(viaReload);
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ THE CAMPAIGN GATE (owner, 2026-08-12): "premium posts are boosted posts
// from boosted campaigns enabled, if it's a normal campaign it shouldnt allow
// the premium boosted posting only the api posting"
// ═══════════════════════════════════════════════════════════════════════════
/** Stubs BOTH `user.findUnique` (plan fallback) and `campaign.findUnique`
 *  (campaign-boosted fallback), for the tests that exercise the DB read. */
function clientReturningWithCampaign(
  user: unknown,
  campaign: { fulfilment: string } | null,
) {
  const findUnique = vi.fn().mockResolvedValue(user);
  const campaignFindUnique = vi.fn().mockResolvedValue(campaign);
  return {
    client: {
      user: { findUnique },
      campaign: { findUnique: campaignFindUnique },
    } as never,
    findUnique,
    campaignFindUnique,
  };
}

describe("resolvePublishDestination — the CAMPAIGN gate", () => {
  it("an eligible, opted-in, DELIVERABLE post is downgraded when the campaign is NOT boosted", async () => {
    const { client } = clientReturning(settledUser("PRO"));
    await expect(
      resolvePublishDestination(premiumIntent({ campaignBoosted: false }), client),
    ).resolves.toBe("PUBLISH_QUEUE");
  });

  it("no campaign at all is NOT boosted", async () => {
    const { client } = clientReturning(settledUser("PRO"));
    await expect(
      resolvePublishDestination(
        premiumIntent({ campaignId: null, campaignBoosted: false }),
        client,
      ),
    ).resolves.toBe("PUBLISH_QUEUE");
  });

  it("outranks nothing and is outranked by nothing — still downgraded on an ineligible tier or an unconfigured Sheet even if `campaignBoosted` were (wrongly) true", async () => {
    for (const plan of ["LITE", "FREE", "ADMIN"] as const) {
      const { client } = clientReturning(settledUser(plan));
      await expect(
        resolvePublishDestination(premiumIntent({ campaignBoosted: true }), client),
      ).resolves.toBe("PUBLISH_QUEUE");
    }
    unprovisionSheet();
    const { client } = clientReturning(settledUser("PRO"));
    await expect(
      resolvePublishDestination(premiumIntent({ campaignBoosted: true }), client),
    ).resolves.toBe("PUBLISH_QUEUE");
  });

  it("re-reads `campaign.fulfilment` fresh when the intent omits `campaignBoosted` — the DB fallback", async () => {
    const boosted = clientReturningWithCampaign(settledUser("PRO"), {
      fulfilment: "BOOSTED",
    });
    await expect(
      resolvePublishDestination(
        intent({ premiumRail: true, campaignBoosted: undefined }),
        boosted.client,
      ),
    ).resolves.toBe("EXTERNAL_SHEET");
    expect(boosted.campaignFindUnique).toHaveBeenCalledWith({
      where: { id: "camp-1" },
      select: { fulfilment: true },
    });

    const normal = clientReturningWithCampaign(settledUser("PRO"), {
      fulfilment: "NORMAL",
    });
    await expect(
      resolvePublishDestination(
        intent({ premiumRail: true, campaignBoosted: undefined }),
        normal.client,
      ),
    ).resolves.toBe("PUBLISH_QUEUE");
  });

  it("a THREADED campaignBoosted is never re-read — the fallback is a fallback, not a double-check", async () => {
    const { client, campaignFindUnique } = clientReturningWithCampaign(
      settledUser("PRO"),
      { fulfilment: "NORMAL" }, // would downgrade if it were ever consulted
    );
    await expect(
      resolvePublishDestination(premiumIntent({ campaignBoosted: true }), client),
    ).resolves.toBe("EXTERNAL_SHEET");
    expect(campaignFindUnique).not.toHaveBeenCalled();
  });
});
