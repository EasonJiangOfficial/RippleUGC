/**
 * A FULL admin at ZERO balance is never refused by an insufficient-credits
 * PRE-CHECK (2026-10-12) — the gates in front of the debit, not the debit
 * itself (that is admin-not-debited.test.ts).
 *
 * Every creator pre-check takes `creditMetered` from ONE place:
 * `requireCreatorWithPlan` (POST /api/editing/requests, GET/POST
 * /api/posts/[id]/edit-request) or the same `isCreditMeteredUser` call in
 * POST /api/posts/batch-plan. So the chain is proven here end to end with the
 * REAL session resolver and the REAL gate functions over a 0-balance account:
 * an admin passes, a scoped admin on the same row is refused (not vacuous).
 *
 * The schedule-time charge sites (POST /api/posts, PATCH /api/posts/[id], the
 * worker) have no pre-check of their own — they reach `debitCreditsInTx`
 * through lib/scheduling/hooks.ts; see the admin block in
 * lib/scheduling/__tests__/credit-charge.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const session = vi.hoisted(() => ({ userId: "admin" }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: session.userId, error: null }),
}));

// The premium rail is only offered where Swello dispatch is configured; the
// money check sits behind that, so it must be "on" for the gate to reach it.
vi.mock("@/lib/swello/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/swello/config")>()),
  swelloScheduleDispatchConfig: () => ({}),
}));

// 2026-10-23 ruling: Pro and Max include monthly edits; only edits past them
// cost credits. Pin the allowance as SPENT so the 0-balance refusal below is
// the over-limit wall (a full admin is still exempt: not metered).
vi.mock("@/lib/editor/monthly-edit-budget", () => ({
  remainingMonthlyEdits: async () => 0,
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { resolveCreatorEditRequestGate } from "@/lib/editor/creator-requests";
import { evaluateEditRequestReadiness } from "@/lib/editor/ingredients";
import { resolvePremiumRailGate } from "@/lib/plan/premium-rail-gate";
import { evaluateBatchEditAssign, evaluateBatchPremium } from "@/lib/planner/batch-plan";

const ADMIN = { id: "admin", plan: "LITE" as const, adminRole: "ADMIN" };
const SCOPED = { id: "scoped", plan: "MAX" as const, adminRole: "USER", adminCapabilities: ["BOOSTED_CAMPAIGNS"] };

beforeEach(async () => {
  fp.reset();
  fp.seedUser(ADMIN);
  fp.seedUser(SCOPED);
  // A real, EMPTY account — the shape that refuses a metered creator.
  await getOrCreateCreditAccount(ADMIN.id);
  await getOrCreateCreditAccount(SCOPED.id);
});

async function sessionFor(userId: string) {
  session.userId = userId;
  const s = await requireCreatorWithPlan();
  if (s.error) throw new Error("no session");
  return s;
}

describe("requireCreatorWithPlan — the source of every route's `creditMetered`", () => {
  it("a full admin keeps MAX features and reads NOT metered", async () => {
    const s = await sessionFor(ADMIN.id);
    expect(s).toMatchObject({ plan: "MAX", creditMetered: false, trialFunded: false });
  });

  it("a scoped admin on MAX is metered (not vacuous)", async () => {
    const s = await sessionFor(SCOPED.id);
    expect(s).toMatchObject({ plan: "MAX", creditMetered: true });
  });
});

describe("the edit pre-check (POST /api/editing/requests, batch-plan edit assign)", () => {
  async function readiness(userId: string) {
    const s = await sessionFor(userId);
    const gate = await resolveCreatorEditRequestGate(userId, s.plan, s.creditMetered);
    return {
      single: evaluateEditRequestReadiness({
        planEligible: gate.planEligible,
        creditMetered: gate.creditMetered,
        balanceCredits: gate.balanceCredits,
        requiredCredits: gate.requiredCredits,
        monthlyEditsRemaining: gate.monthlyEditsRemaining,
        hasReferenceVideo: true,
        trialEditsRemaining: gate.trialEditsRemaining,
        ingredientCount: 1,
        autoEdit: true,
        ingredientBytes: 0,
      }),
      batch: evaluateBatchEditAssign(gate, 5, true),
    };
  }

  it("a full admin at 0 balance can submit, and a 5-video batch is not blocked", async () => {
    const r = await readiness(ADMIN.id);
    expect(r.single).toMatchObject({ canSubmit: true, shortfallCredits: 0 });
    expect(r.batch).toMatchObject({ offered: true, blocked: null });
  });

  it("a scoped admin at 0 balance, past the included edits, is refused MONTHLY_EDIT_LIMIT", async () => {
    const r = await readiness(SCOPED.id);
    expect(r.single.blockers).toContain("MONTHLY_EDIT_LIMIT");
    expect(r.batch).toMatchObject({ offered: true, blocked: { reason: "MONTHLY_EDIT_LIMIT" } });
  });
});

describe("the premium-rail pre-check (POST /api/posts/batch-plan)", () => {
  async function offer(userId: string) {
    const s = await sessionFor(userId);
    const gate = await resolvePremiumRailGate(userId, s.plan, s.creditMetered);
    return evaluateBatchPremium(gate, 4, null, true);
  }

  // SPEC CHANGE 2026-10-21: boosted posting ended, so the premium rail is
  // offered to nobody — a full admin and a scoped admin alike. These two cases
  // used to pin "offered, unblocked" and "offered, blocked on credits".
  it("a full admin is NOT offered the retired rail", async () => {
    expect(await offer(ADMIN.id)).toMatchObject({ offered: false });
  });

  it("a scoped admin is NOT offered the retired rail either", async () => {
    expect(await offer(SCOPED.id)).toMatchObject({ offered: false });
  });
});
