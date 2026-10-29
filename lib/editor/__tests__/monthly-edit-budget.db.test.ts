/**
 * THE EDITS PRO AND MAX INCLUDE EACH MONTH, ON A REAL POSTGRES LANE.
 *
 * Owner, 2026-10-23: *"Just offer editing services for Pro and Max. Don't
 * offer any credits."* / *"I want the credit packs live so people can buy
 * editing if they want"*. An admin sets the limit per plan
 * (`SiteSettings.proMonthlyEditLimit` / `maxMonthlyEditLimit`); an edit inside
 * it costs nothing, and each video over it debits 4 purchased credits.
 *
 * REAL: Postgres, the advisory lock, `createEditRequest` end to end, the credit
 * engine, the ledger, the timeout sweep and the kill switch. Only notifications
 * are stubbed. Every row is named with this run's prefix and deleted after; the
 * SiteSettings limits and the kill switch are put back as they were.
 *
 *   scripts/qa/infra/createdb-lane.sh <lane>
 *   QA_LANE=<lane> scripts/qa/infra/qa.sh vitest lib/editor/__tests__/monthly-edit-budget.db.test.ts
 *
 * ⛔ SKIPPED unless DATABASE_URL is a local QA LANE (`ripplev2_qa_<lane>`): the
 * shared hunt database and anything remote are never written to.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/editor/notifications", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([k, v]) => [k, typeof v === "function" ? vi.fn(async () => undefined) : v]),
  );
});

import { prisma } from "@/lib/prisma";
import { createEditRequest, EDIT_REQUEST_CLAIM_WINDOW_MS, EDIT_REQUEST_REF_TYPE } from "@/lib/editor/requests";
import { remainingMonthlyEdits } from "@/lib/editor/monthly-edit-budget";
import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";
import { billingPeriodStart } from "@/lib/credits/billing-cycle";

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
const ON_LANE = ["localhost", "127.0.0.1"].includes(url.hostname) && /^\/ripplev2_qa_[a-z0-9_]+$/.test(url.pathname);

const R = `meb${Date.now().toString(36)}`;
const LIMIT_MESSAGE = "This month's edits are used. Buy a credit pack for more.";
const REF = "https://www.tiktok.com/@ref/video/1";
const H = 3_600_000;
let n = 0;

type Plan = "PRO" | "MAX" | "ADMIN" | "LITE";

async function creator(opts: {
  plan?: Plan;
  balance?: number | null;
  adminRole?: string | null;
  trialEndsAt?: Date | null;
  createdAt?: Date;
} = {}) {
  const id = `${R}-u${++n}`;
  const user = await prisma.user.create({
    data: {
      id,
      email: `${id}@qa.invalid`,
      plan: opts.plan ?? "PRO",
      adminRole: (opts.adminRole ?? undefined) as never,
      trialEndsAt: opts.trialEndsAt ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
    select: { id: true, createdAt: true, adminRole: true },
  });
  if (opts.balance !== null) {
    await prisma.creditAccount.create({ data: { userId: id, balanceCredits: opts.balance ?? 0 } });
  }
  return user;
}

function submit(creatorUserId: string, plan: Plan = "PRO", videoCount = 1) {
  return createEditRequest({ creatorUserId, plan, referenceVideoId: REF, title: "Monthly", videoCount });
}

async function setLimits(pro: number | null, max: number | null) {
  await prisma.siteSettings.upsert({
    where: { id: "default" },
    create: { id: "default", proMonthlyEditLimit: pro, maxMonthlyEditLimit: max },
    update: { proMonthlyEditLimit: pro, maxMonthlyEditLimit: max },
  });
}

const ledger = (userId: string) =>
  prisma.creditLedgerEntry.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
const balanceOf = async (userId: string) =>
  Number((await prisma.creditAccount.findUnique({ where: { userId } }))?.balanceCredits ?? 0);
const requestCount = (creatorUserId: string) => prisma.editRequest.count({ where: { creatorUserId } });

let savedLimits: { proMonthlyEditLimit: number | null; maxMonthlyEditLimit: number | null } | null = null;

describe.skipIf(!ON_LANE)("included monthly edits on Postgres", () => {
  beforeAll(async () => {
    savedLimits = await prisma.siteSettings.findUnique({
      where: { id: "default" },
      select: { proMonthlyEditLimit: true, maxMonthlyEditLimit: true },
    });
  });

  afterAll(async () => {
    const users = { startsWith: `${R}-` };
    await prisma.creditKillSwitch.deleteMany({ where: { id: "default", engagedBy: R } });
    await prisma.editRequest.deleteMany({ where: { creatorUserId: users } });
    await prisma.scheduledPost.deleteMany({ where: { userId: users } });
    await prisma.creditLedgerEntry.deleteMany({ where: { userId: users } });
    await prisma.creditAccount.deleteMany({ where: { userId: users } });
    await prisma.user.deleteMany({ where: { id: users } });
    if (savedLimits) await setLimits(savedLimits.proMonthlyEditLimit, savedLimits.maxMonthlyEditLimit);
    await prisma.$disconnect();
  });

  it("PRO, limit 7: seven single-video edits write no ledger row; the eighth debits exactly 4", async () => {
    await setLimits(7, 11);
    const u = await creator({ balance: 10 });
    for (let i = 0; i < 7; i += 1) {
      expect(await submit(u.id)).toMatchObject({ ok: true, creditsCharged: 0 });
    }
    expect(await ledger(u.id)).toHaveLength(0);
    expect(await remainingMonthlyEdits(prisma, u, "PRO")).toBe(0);

    expect(await submit(u.id)).toMatchObject({ ok: true, creditsCharged: 4 });
    const rows = await ledger(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "DEBIT", action: "EDIT", unitCount: 1, refType: EDIT_REQUEST_REF_TYPE });
    expect(Number(rows[0].amountCredits)).toBe(-4);
    expect(await balanceOf(u.id)).toBe(6);
  });

  it("the eighth with fewer than 4 credits: 402 with the exact message, no EditRequest and no ledger row", async () => {
    await setLimits(7, 11);
    const u = await creator({ balance: 3 });
    for (let i = 0; i < 7; i += 1) await submit(u.id);
    expect(await submit(u.id)).toEqual(expect.objectContaining({
      ok: false, status: 402, reason: "MONTHLY_EDIT_LIMIT", message: LIMIT_MESSAGE,
      requiredCredits: 4, balanceCredits: 3, shortfallCredits: 1,
    }));
    expect(await requestCount(u.id)).toBe(7);
    expect(await ledger(u.id)).toHaveLength(0);
    expect(await balanceOf(u.id)).toBe(3);
  });

  it("a 3-video request with 2 included edits left debits exactly 4", async () => {
    await setLimits(7, 11);
    const u = await creator({ balance: 20 });
    expect(await submit(u.id, "PRO", 5)).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(await submit(u.id, "PRO", 3)).toMatchObject({ ok: true, creditsCharged: 4 });
    const rows = await ledger(u.id);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].amountCredits)).toBe(-4);
    expect(rows[0].unitCount).toBe(1);
  });

  it("a CANCELLED row frees its slot; trial-subsidised and previous-period rows are not counted", async () => {
    await setLimits(2, 11);
    const u = await creator({ balance: 0, createdAt: new Date("2026-01-05T12:00:00Z") });
    const now = new Date();
    const periodStart = billingPeriodStart(u, now);
    const base = { creatorUserId: u.id, referenceVideoId: REF, claimDeadlineAt: new Date(now.getTime() + 24 * H) };
    await prisma.editRequest.createMany({ data: [
      { ...base, id: `${R}-er-cancelled`, status: "CANCELLED", cancelReason: "CREATOR", cancelledAt: now },
      { ...base, id: `${R}-er-trial`, trialSubsidised: true },
      { ...base, id: `${R}-er-previous`, createdAt: new Date(periodStart.getTime() - H) },
      { ...base, id: `${R}-er-current` },
    ] });
    expect(await remainingMonthlyEdits(prisma, u, "PRO", now)).toBe(1);

    await prisma.editRequest.update({
      where: { id: `${R}-er-current` },
      data: { status: "CANCELLED", cancelReason: "CREATOR", cancelledAt: now },
    });
    expect(await remainingMonthlyEdits(prisma, u, "PRO", now)).toBe(2);
  });

  it("null never debits, 0 pauses editing, and MAX reads maxMonthlyEditLimit", async () => {
    await setLimits(null, null);
    const unlimited = await creator({ balance: 0 });
    expect(await submit(unlimited.id, "PRO", 20)).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(await remainingMonthlyEdits(prisma, unlimited, "PRO")).toBeNull();
    expect(await ledger(unlimited.id)).toHaveLength(0);

    // billing-F3 / ui-F2: 0 = editing paused. Credits on hand do not unblock
    // it, and nothing is debited or created.
    await setLimits(0, 3);
    const paused = await creator({ balance: 8 });
    expect(await remainingMonthlyEdits(prisma, paused, "PRO")).toBe("PAUSED");
    expect(await submit(paused.id, "PRO", 2)).toMatchObject({
      ok: false,
      status: 403,
      reason: "EDITING_DISABLED",
      message: "Editing is paused right now.",
    });
    expect(await ledger(paused.id)).toHaveLength(0);

    const max = await creator({ plan: "MAX", balance: 0 });
    expect(await remainingMonthlyEdits(prisma, max, "MAX")).toBe(3);
    for (let i = 0; i < 3; i += 1) {
      expect(await submit(max.id, "MAX")).toMatchObject({ ok: true, creditsCharged: 0 });
    }
    expect(await submit(max.id, "MAX")).toMatchObject({ ok: false, status: 402, reason: "MONTHLY_EDIT_LIMIT" });
  });

  it("a trial with a 0 balance: five edits with no ledger row, the sixth is TRIAL_EDIT_LIMIT 403", async () => {
    await setLimits(0, 0);
    const u = await creator({ plan: "MAX", balance: 0, trialEndsAt: new Date(Date.now() + 3 * 24 * H) });
    for (let i = 0; i < 5; i += 1) {
      expect(await submit(u.id, "MAX")).toMatchObject({ ok: true, creditsCharged: 0 });
    }
    expect(await submit(u.id, "MAX")).toMatchObject({ ok: false, status: 403, reason: "TRIAL_EDIT_LIMIT" });
    expect(await ledger(u.id)).toHaveLength(0);
    expect(await requestCount(u.id)).toBe(5);
  });

  it("the ADMIN plan and a full admin are never limited and never debited", async () => {
    await setLimits(0, 0);
    const adminPlan = await creator({ plan: "ADMIN", balance: null });
    const fullAdmin = await creator({ plan: "MAX", adminRole: "ADMIN", balance: 0 });
    for (let i = 0; i < 3; i += 1) {
      expect(await submit(adminPlan.id, "ADMIN")).toMatchObject({ ok: true, creditsCharged: 0 });
      expect(await submit(fullAdmin.id, "MAX")).toMatchObject({ ok: true, creditsCharged: 0 });
    }
    expect(await remainingMonthlyEdits(prisma, adminPlan, "ADMIN")).toBeNull();
    expect(await remainingMonthlyEdits(prisma, fullAdmin, "MAX")).toBeNull();
    expect(await ledger(adminPlan.id)).toHaveLength(0);
    expect(await ledger(fullAdmin.id)).toHaveLength(0);
  });

  it("LITE with no assignment is PLAN_NOT_ELIGIBLE; a named-editor hand-off is not an EditRequest and is not counted", async () => {
    await setLimits(2, 11);
    const lite = await creator({ plan: "LITE", balance: null });
    expect(await submit(lite.id, "LITE")).toMatchObject({ ok: false, status: 403, reason: "PLAN_NOT_ELIGIBLE" });
    expect(await requestCount(lite.id)).toBe(0);

    // The named rail's hand-off state is clocks on the post (PATCH HAND_OFF);
    // it creates no EditRequest, so it cannot eat an included edit.
    const pro = await creator({ balance: 0 });
    await prisma.scheduledPost.create({ data: {
      id: `${R}-sp-handoff`, userId: pro.id, description: "named hand-off",
      scheduledAt: new Date(Date.now() + 24 * H),
      editClaimDueAt: new Date(Date.now() + 24 * H), editorHandOffNote: "cut it tight",
    } });
    expect(await requestCount(pro.id)).toBe(0);
    expect(await remainingMonthlyEdits(prisma, pro, "PRO")).toBe(2);
  });

  it("two parallel submits at limit - 1 with a 0 balance: exactly one succeeds, the other gets 402", async () => {
    await setLimits(2, 11);
    const u = await creator({ balance: 0 });
    expect(await submit(u.id)).toMatchObject({ ok: true, creditsCharged: 0 });
    const results = await Promise.all([submit(u.id), submit(u.id)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      expect.objectContaining({ status: 402, reason: "MONTHLY_EDIT_LIMIT", message: LIMIT_MESSAGE }),
    ]);
    expect(await requestCount(u.id)).toBe(2);
    expect(await ledger(u.id)).toHaveLength(0);
  });

  it("a paid over-limit request that times out is refunded its 4", async () => {
    // Limit 1 with the one included edit used (0 now pauses editing).
    await setLimits(1, 11);
    const u = await creator({ balance: 4 });
    expect(await submit(u.id)).toMatchObject({ ok: true, creditsCharged: 0 });
    const paid = await submit(u.id);
    if (!paid.ok) throw new Error(`setup failed: ${paid.reason}`);
    expect(paid.creditsCharged).toBe(4);
    expect(await balanceOf(u.id)).toBe(0);

    await prisma.editRequest.update({
      where: { id: paid.editRequestId },
      data: { claimDeadlineAt: new Date(Date.now() - EDIT_REQUEST_CLAIM_WINDOW_MS) },
    });
    await sweepEditRequestTimeouts(new Date());

    const refunds = (await ledger(u.id)).filter((e) => e.type === "REFUND" && e.refId === paid.editRequestId);
    expect(refunds.map((e) => Number(e.amountCredits))).toEqual([4]);
    expect(await balanceOf(u.id)).toBe(4);
  });

  it("the kill switch: an in-limit edit still succeeds, an over-limit edit gets CREDITS_HALTED", async () => {
    await setLimits(1, 11);
    const u = await creator({ balance: 10 });
    const prior = await prisma.creditKillSwitch.findUnique({ where: { id: "default" } });
    await prisma.creditKillSwitch.upsert({
      where: { id: "default" },
      create: { id: "default", engaged: true, reason: "qa monthly edits", engagedBy: R },
      update: { engaged: true, reason: "qa monthly edits", engagedBy: R },
    });
    try {
      expect(await submit(u.id)).toMatchObject({ ok: true, creditsCharged: 0 });
      expect(await submit(u.id)).toMatchObject({ ok: false, status: 402, reason: "CREDITS_HALTED" });
      expect(await requestCount(u.id)).toBe(1);
      expect(await ledger(u.id)).toHaveLength(0);
    } finally {
      if (prior) {
        await prisma.creditKillSwitch.update({
          where: { id: "default" },
          data: { engaged: prior.engaged, reason: prior.reason, engagedBy: prior.engagedBy, engagedAt: prior.engagedAt },
        });
      } else {
        await prisma.creditKillSwitch.delete({ where: { id: "default" } });
      }
    }
  });
});
