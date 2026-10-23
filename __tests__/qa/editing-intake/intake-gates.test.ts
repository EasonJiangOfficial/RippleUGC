/**
 * editing-intake-01 / -02 / -03 — THE SUBMIT GATES THAT DISAGREE WITH
 * WHAT THE CREATOR IS SHOWN.
 *
 * Every case below was first reproduced black-box against the lane
 * `ripplev2_qa_editing_intake` (scratchpad/qa-ledger/editing-intake.md); this
 * file is the white-box half, against the same fake-Prisma harness the
 * marketplace suites use, so a fixer can turn it green without a database.
 *
 *   -01  a LITE creator with an EditorAssignment is refused by the PAGE
 *        (`isLiteEditingLocked` → /billing) and admitted by the API
 *        (`canUseEditing` → the named-editor HAND_OFF succeeds, the queue lists
 *        the job). Owner 2026-09-04: "Editing is only included in the Pro and
 *        Max plans." One rule, two answers.
 *        ⬅️ SPEC CHANGE 2026-10-21. Owner: "only availbe on max and pro plan
 *        unless assigned an editor". The two must still agree, but on the
 *        other answer: the assignment now ADMITS the LITE creator on both.
 *   -02  `User.autoEditingEnabled = false` is honoured by /editing (redirect
 *        to /posts/create) and by GET /api/creator/editing-queue (visible:false)
 *        and by NO submit path: `createEditRequest` charges 4 credits and fans
 *        the job out to every editor for a creator who switched editing off.
 *   -03  `assertTrialEditBudget` counts EVERY non-cancelled request the
 *        account ever made, so a creator who paid for six edits before their
 *        trial is refused at "you have used all 5" with 0 subsidised edits used.
 *   -04  lives in intake-admin-trial.db.test.ts: the fake ignores `select`, and
 *        the defect IS the select.
 *
 * Control cases pass, which shows the harness is sound and the red ones are
 * the defects.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;

/**
 * ONE CONTAINED CAST, and it is the convention this harness already uses on
 * itself: `createFakeMarketplacePrisma().client` is deliberately typed
 * `Record<string, unknown>` because the fake implements a SUBSET of the Prisma
 * surface (see the docblock on its own `tx` cast in
 * `lib/editor/__tests__/fake-marketplace-prisma.ts`). Without this, every read
 * through it is `unknown` (TS18046) and it cannot be passed to the production
 * helpers below, whose parameter is `typeof prisma | Prisma.TransactionClient`
 * (TS2345).
 *
 * ⚠️ It is NOT a claim that the fake satisfies the whole client, and it weakens
 * no assertion: the calls below still run against the fake's real in-memory
 * implementations, and a model the fake does not implement still fails at
 * runtime exactly as before.
 */
const db = fake.client as unknown as PrismaClient;

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));
// Included monthly edits (owner, 2026-10-23). `remaining: 0` = every video is
// over the month's limit and paid, which is the money the controls below
// assert. The real count runs on Postgres in monthly-edit-budget.db.test.ts.
const monthlyEdits = vi.hoisted(() => ({ remaining: 0 as number | null }));
vi.mock("@/lib/editor/monthly-edit-budget", () => ({
  remainingMonthlyEdits: vi.fn(async () => monthlyEdits.remaining),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({ id: "org_platform", isPlatformOrg: true })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

import { createEditRequest } from "@/lib/editor/requests";
import { assertTrialEditBudget, remainingTrialEdits } from "@/lib/editor/trial-subsidy";
import { canUseEditing } from "@/lib/editor/editing-access";
import { isLiteEditingLocked } from "@/lib/editor/lite-editing-lock";
import { TRIAL_FREE_EDITS } from "@/lib/trial-gate";
import { TRIAL_CREDIT_GRANT } from "@/lib/credits/trial-grant";

const FUTURE = new Date(Date.now() + 3 * 86_400_000);
const LONG_AGO = new Date(Date.now() - 60 * 86_400_000);

function submit(creatorUserId: string, plan: "MAX" | "PRO" | "ADMIN", n: number) {
  return createEditRequest({
    creatorUserId,
    plan,
    referenceVideoId: `https://www.tiktok.com/@ref/video/${n}`,
    title: `video ${n}`,
  });
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

describe("editing-intake-01 — the LITE lock and the send-clips gate must agree", () => {
  it("control — a LITE creator with NO assigned editor is refused by both", () => {
    expect(isLiteEditingLocked("LITE")).toBe(true);
    expect(canUseEditing("LITE", false)).toBe(false);
  });

  it("editing-intake-01 — a LITE creator WITH an assigned editor is admitted by both (owner, 2026-10-21)", () => {
    // INVARIANT (unchanged): the page lock and the HAND_OFF gate give ONE
    // answer. The answer moved: an assignment unlocks any plan.
    expect(isLiteEditingLocked("LITE", true)).toBe(false);
    expect(canUseEditing("LITE", true)).toBe(true);
    for (const plan of ["FREE", "LITE", "PRO", "MAX", "ADMIN"] as const) {
      for (const assigned of [true, false]) {
        expect(canUseEditing(plan, assigned)).toBe(!isLiteEditingLocked(plan, assigned));
      }
    }
  });
});

describe("editing-intake-02 — auto-editing switched OFF must refuse every submit path", () => {
  it("control — with the switch on, a PRO creator's submit is charged and created", async () => {
    fake.seedUser({ id: "u_on", plan: "PRO", ...({ autoEditingEnabled: true } as object) });
    await fake.seedCredits("u_on", 20);
    const res = await submit("u_on", "PRO", 1);
    expect(res.ok).toBe(true);
    expect(res.ok && res.creditsCharged).toBe(4);
  });

  it("control — inside the month's included edits the same submit is created and charges 0", async () => {
    fake.seedUser({ id: "u_on_free", plan: "PRO", ...({ autoEditingEnabled: true } as object) });
    await fake.seedCredits("u_on_free", 0);
    monthlyEdits.remaining = 7;
    try {
      const res = await submit("u_on_free", "PRO", 1);
      expect(res).toMatchObject({ ok: true, creditsCharged: 0 });
      expect(fake.credits.ledgerEntries.size).toBe(0);
    } finally {
      monthlyEdits.remaining = 0;
    }
  });

  it("editing-intake-02 — with the switch OFF the same submit still charges 4 credits and creates the job", async () => {
    fake.seedUser({ id: "u_off", plan: "PRO", ...({ autoEditingEnabled: false } as object) });
    await fake.seedCredits("u_off", 20);
    const res = await submit("u_off", "PRO", 1);
    // INVARIANT: a creator who turned editing off in settings cannot be
    // charged for an editing request (the page they would read it on redirects
    // them to /posts/create, and the queue reports visible:false).
    expect(res.ok).toBe(false);
    expect((await db.creditAccount.findUnique({ where: { userId: "u_off" } }))?.balanceCredits.toNumber()).toBe(20);
    expect(fake.editRequests.size).toBe(0);
  });
});

describe("editing-intake-03 — the trial cap counts only edits raised ON the trial", () => {
  async function seedLapsedThenTrial(id: string, oldEdits: number) {
    fake.seedUser({
      id,
      plan: "MAX",
      trialEndsAt: FUTURE,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      ...({ creatorTrialGrantedAt: new Date(Date.now() - 86_400_000) } as object),
    });
    // The trial's own funding, derived — 20 (five edits) since the owner's
    // 2026-10-21 "trial 20". A typed figure here would describe a grant no
    // trial receives any more.
    await fake.seedCredits(id, TRIAL_CREDIT_GRANT);
    for (let i = 0; i < oldEdits; i++) {
      fake.editRequests.set(`old_${id}_${i}`, {
        id: `old_${id}_${i}`,
        creatorUserId: id,
        brandId: null,
        campaignId: null,
        referenceVideoId: "https://www.tiktok.com/@old/video/1",
        referenceVideoType: null,
        referenceVideoSnapshot: null,
        title: `old paid edit ${i}`,
        caption: null,
        notes: null,
        status: "DELIVERED",
        editorUserId: "ed_old",
        creditsCharged: 4,
        trialSubsidised: false,
        createdAt: LONG_AGO,
      } as never);
    }
  }

  it("control — a fresh trial account has all five edits available", async () => {
    await seedLapsedThenTrial("u_fresh", 0);
    expect(await remainingTrialEdits("u_fresh", db)).toBe(TRIAL_FREE_EDITS);
  });

  it("editing-intake-03 — six edits paid for BEFORE the trial leave the trial with five, not zero", async () => {
    await seedLapsedThenTrial("u_lapsed", 6);
    const user = await db.user.findUnique({
      where: { id: "u_lapsed" },
      select: { stripeSubscriptionId: true, trialEndsAt: true, plan: true },
    });
    const verdict = await assertTrialEditBudget(db, "u_lapsed", user, new Date());
    // INVARIANT: the five-edit subsidy is a bound on Ripple's editor spend on
    // THIS trial; requests charged in full on a paid plan a month earlier were
    // never subsidised and cannot consume it. Today `used` is 6 and the creator
    // is told "you have used all 5".
    expect(verdict.subsidised).toBe(true);
    expect(verdict.allowed).toBe(true);
    expect(await remainingTrialEdits("u_lapsed", db)).toBe(TRIAL_FREE_EDITS);
  });
});
