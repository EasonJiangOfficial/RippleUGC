/**
 * lib/scheduling/__tests__/destination.test.ts
 *
 * The destination seam is LIVE as of Ripple V2 (owner spec Q4, verbatim:
 * "sheet replaces autoposting for pro and max plan / for lite it uses postforme
 * still"). This file pins the routing table, the trial trap, the
 * only-what-would-publish rule, and the drift guard on the duplicated
 * `effectivePlan`.
 *
 * `lib/plan/publish-routing.ts` — previously a module with ZERO consumers —
 * is the tier predicate under test here, reached through the resolver rather
 * than asserted directly, so "the routing table exists" and "the routing table
 * is what production consults" are the same assertion.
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
];

function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: "user-1",
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    ...over,
  };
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

describe("resolvePublishDestination — the Q4 tier split", () => {
  it.each([
    ["PRO", "EXTERNAL_SHEET"],
    ["MAX", "EXTERNAL_SHEET"],
    // Q4 verbatim: "for lite it uses postforme still".
    ["LITE", "PUBLISH_QUEUE"],
    // Not a V2 tier — lapsed trials / coaching accounts. Routing them to a
    // STAFF queue would commit staff to posting for non-paying users.
    ["FREE", "PUBLISH_QUEUE"],
    // Operators keep an end-to-end testable publish path.
    ["ADMIN", "PUBLISH_QUEUE"],
  ] as const)("routes %s to %s", async (plan, expected) => {
    const { client } = clientReturning(settledUser(plan));
    await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
      expected,
    );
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
    await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
      "EXTERNAL_SHEET",
    );
  });

  it("covers EVERY tier in PLAN_TIERS — no tier is left undecided", async () => {
    // Adding a tier to the Plan enum without deciding its routing must not slip
    // through as an untested case.
    for (const plan of PLAN_TIERS) {
      const { client } = clientReturning(settledUser(plan));
      const got = await resolvePublishDestination(intent(), client);
      expect(["PUBLISH_QUEUE", "EXTERNAL_SHEET"]).toContain(got);
    }
  });

  it("reads the EFFECTIVE plan, so a LAPSED TRIAL storing MAX is NOT handed off", async () => {
    // THE TRAP. 135 of production's 139 MAX rows are trial-created. A lapsed
    // trial still STORES `MAX` while resolving to FREE, so keying off the raw
    // column would route a non-paying user's posts into the paid staff queue —
    // Ripple staff manually posting for free-riders.
    const { client } = clientReturning({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
      "PUBLISH_QUEUE",
    );
  });

  it("an ACTIVE trial resolves to MAX and IS handed off", async () => {
    const { client } = clientReturning({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
      "EXTERNAL_SHEET",
    );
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

  it("diverts a PRO/MAX row for EVERY origin that does publish with a video", async () => {
    for (const origin of ORIGINS) {
      const { client } = clientReturning(settledUser("PRO"));
      await expect(
        resolvePublishDestination(intent({ origin }), client),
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
  it("falls back to the publish queue for PRO/MAX when the Sheet is NOT configured", async () => {
    unprovisionSheet();
    // (Q17: the ULTRA arm folded into MAX — see the tier-split describe above.)
    for (const plan of ["PRO", "MAX"] as const) {
      const { client } = clientReturning(settledUser(plan));
      await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
        "PUBLISH_QUEUE",
      );
    }
  });

  it("SAYS SO LOUDLY — the fallback is never silent", async () => {
    // This is the one case where a PRO/MAX post auto-publishes contrary to Q4.
    // A silent fallback would make that indistinguishable from the feature
    // working, which is how an unprovisioned integration stays unprovisioned.
    unprovisionSheet();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = clientReturning(settledUser("MAX"));
    await resolvePublishDestination(intent(), client);

    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toMatch(/WILL auto-publish/);
    expect(message).toMatch(/Q4/);
    for (const name of HANDOFF_SHEET_ENV_VARS) expect(message).toContain(name);
    warn.mockRestore();
  });

  it("stays silent for a tier that was never going to hand off", async () => {
    // A LITE user auto-publishing is the SPEC, not a degraded fallback. Warning
    // about it would bury the real signal under one line per LITE post.
    unprovisionSheet();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client } = clientReturning(settledUser("LITE"));
    await resolvePublishDestination(intent(), client);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("a PARTIALLY configured Sheet is NOT configured", async () => {
    // Three of four variables is not a working integration; routing on it would
    // hand posts to a writer guaranteed to fail.
    delete process.env.HANDOFF_SHEET_REFRESH_TOKEN;
    const { client } = clientReturning(settledUser("MAX"));
    await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
      "PUBLISH_QUEUE",
    );
  });

  it("activates the instant the Sheet IS configured — no deploy needed", async () => {
    unprovisionSheet();
    const { client: before } = clientReturning(settledUser("MAX"));
    expect(await resolvePublishDestination(intent(), before)).toBe("PUBLISH_QUEUE");

    provisionSheet();
    const { client: after } = clientReturning(settledUser("MAX"));
    expect(await resolvePublishDestination(intent(), after)).toBe("EXTERNAL_SHEET");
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
