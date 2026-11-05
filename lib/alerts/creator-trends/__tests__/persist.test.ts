/**
 * Unit tests for the persistence planner (§9.2) — cooldown skip / re-fire /
 * inverse-pair auto-dismiss / same-key pre-dedupe decisions — plus the
 * guarded executor (conditional readAt/dismissedAt resets, dismiss-race
 * safety).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockPrisma = vi.hoisted(() => ({
  creatorTrendAlert: {
    create: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  planWrites,
  executeTrendWritePlan,
  type ExistingTrendAlertRow,
} from "@/lib/alerts/creator-trends/persist";
import type { CandidateAlert } from "@/lib/alerts/creator-trends/types";

const NOW = new Date("2026-06-10T05:30:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function cand(over: Partial<CandidateAlert> = {}): CandidateAlert {
  return {
    creatorId: "creator-1",
    alertType: "MOMENTUM_DECLINE",
    severity: "WARN",
    period: "7d",
    title: "Views dropped week-over-week",
    message: "Views fell 45% week-over-week (200 → 110).",
    context: { recentViews: 110, priorViews: 200, deltaPct: -45 },
    cooldownDays: 7,
    ...over,
  };
}

function row(over: Partial<ExistingTrendAlertRow> = {}): ExistingTrendAlertRow {
  return {
    id: "row-1",
    creatorId: "creator-1",
    alertType: "MOMENTUM_DECLINE",
    period: "7d",
    cooldownUntil: new Date(NOW.getTime() - DAY_MS), // past → re-fire allowed
    dismissedAt: null,
    ...over,
  };
}

describe("planWrites", () => {
  it("CREATEs a candidate with no existing row, cooldownUntil = now + cooldownDays", () => {
    const plan = planWrites([], [cand()], NOW);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].candidate.alertType).toBe("MOMENTUM_DECLINE");
    expect(plan.upserts[0].cooldownUntil.getTime()).toBe(
      NOW.getTime() + 7 * DAY_MS,
    );
    expect(plan.autoDismissIds).toEqual([]);
    expect(plan.skippedInCooldown).toBe(0);
  });

  it("skips entirely (zero writes) while the existing row is in cooldown", () => {
    const existing = row({
      cooldownUntil: new Date(NOW.getTime() + 3 * DAY_MS),
    });
    const plan = planWrites([existing], [cand()], NOW);
    expect(plan.upserts).toHaveLength(0);
    expect(plan.skippedInCooldown).toBe(1);
  });

  it("re-fires past cooldown — upsert refreshes snapshot with a new cooldownUntil", () => {
    const plan = planWrites([row()], [cand({ cooldownDays: 14, alertType: "CADENCE_COLLAPSE" })], NOW);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].cooldownUntil.getTime()).toBe(
      NOW.getTime() + 14 * DAY_MS,
    );
  });

  it("keys cooldown on (creatorId, alertType, period) — other creators unaffected", () => {
    const existing = row({
      creatorId: "creator-2",
      cooldownUntil: new Date(NOW.getTime() + 3 * DAY_MS),
    });
    const plan = planWrites([existing], [cand()], NOW);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.skippedInCooldown).toBe(0);
  });

  it("auto-dismisses an active MOMENTUM_DECLINE when MOMENTUM_SURGE fires", () => {
    const decline = row({ id: "decline-1", alertType: "MOMENTUM_DECLINE" });
    const plan = planWrites(
      [decline],
      [cand({ alertType: "MOMENTUM_SURGE", severity: "WIN" })],
      NOW,
    );
    expect(plan.autoDismissIds).toEqual(["decline-1"]);
  });

  it("auto-dismisses an active ENGAGEMENT_SURGE when ENGAGEMENT_DECLINE fires (symmetric)", () => {
    const surge = row({ id: "surge-1", alertType: "ENGAGEMENT_SURGE" });
    const plan = planWrites(
      [surge],
      [cand({ alertType: "ENGAGEMENT_DECLINE", severity: "INFO" })],
      NOW,
    );
    expect(plan.autoDismissIds).toEqual(["surge-1"]);
  });

  it("does NOT re-dismiss an opposite row that is already dismissed (idempotent re-runs)", () => {
    const decline = row({
      id: "decline-1",
      alertType: "MOMENTUM_DECLINE",
      dismissedAt: new Date(NOW.getTime() - 60_000),
    });
    const plan = planWrites(
      [decline],
      [cand({ alertType: "MOMENTUM_SURGE", severity: "WIN" })],
      NOW,
    );
    expect(plan.autoDismissIds).toEqual([]);
  });

  it("still dismisses the opposite row when the firing side is itself cooldown-skipped", () => {
    const surgeRow = row({
      id: "surge-row",
      alertType: "MOMENTUM_SURGE",
      cooldownUntil: new Date(NOW.getTime() + 3 * DAY_MS),
    });
    const decline = row({ id: "decline-1", alertType: "MOMENTUM_DECLINE" });
    const plan = planWrites(
      [surgeRow, decline],
      [cand({ alertType: "MOMENTUM_SURGE", severity: "WIN" })],
      NOW,
    );
    expect(plan.upserts).toHaveLength(0); // surge write suppressed
    expect(plan.autoDismissIds).toEqual(["decline-1"]); // contradiction still cleared
  });

  it("a dismissed alert within its snooze window does not resurface", () => {
    // Dismiss extends cooldownUntil (the API route does max(cooldown, now+7d));
    // a candidate landing inside that window plans no write.
    const dismissed = row({
      dismissedAt: new Date(NOW.getTime() - 2 * DAY_MS),
      cooldownUntil: new Date(NOW.getTime() + 5 * DAY_MS),
    });
    const plan = planWrites([dismissed], [cand()], NOW);
    expect(plan.upserts).toHaveLength(0);
    expect(plan.skippedInCooldown).toBe(1);
  });

  it("pre-dedupes same-key candidates within one run, keeping the strongest", () => {
    const weak = cand({ context: { recentViews: 110, priorViews: 200, deltaPct: -45 } });
    const strong = cand({ context: { recentViews: 40, priorViews: 200, deltaPct: -80 } });
    const plan = planWrites([], [weak, strong], NOW);

    expect(plan.upserts).toHaveLength(1); // never two writes to one row
    expect(plan.upserts[0].candidate.context.deltaPct).toBe(-80);
    expect(plan.skippedInCooldown).toBe(0); // dedupe is not a cooldown skip
  });

  it("pre-dedupe ties (no numeric strength signal) keep the FIRST candidate", () => {
    const first = cand({
      alertType: "CADENCE_COLLAPSE",
      context: { priorPosts: 4, recentPosts: 1 },
    });
    const second = cand({
      alertType: "CADENCE_COLLAPSE",
      context: { priorPosts: 9, recentPosts: 0 },
    });
    const plan = planWrites([], [first, second], NOW);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].candidate.context.priorPosts).toBe(4);
  });

  it("does NOT dedupe across distinct period keys (two breakout posts stay separate)", () => {
    const b1 = cand({ alertType: "BREAKOUT_POST", period: "7d#post-1", context: { postId: "post-1", multiplier: 3.5 } });
    const b2 = cand({ alertType: "BREAKOUT_POST", period: "7d#post-2", context: { postId: "post-2", multiplier: 4.1 } });
    const plan = planWrites([], [b1, b2], NOW);
    expect(plan.upserts).toHaveLength(2);
  });
});

describe("executeTrendWritePlan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.creatorTrendAlert.create.mockResolvedValue({});
    mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 1 });
  });

  const uniqueViolation = () =>
    new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "test",
    });

  it("re-fires via a GUARDED updateMany — cooldown re-checked at write time, resets readAt/dismissedAt", async () => {
    const plan = planWrites([row()], [cand()], NOW);
    const result = await executeTrendWritePlan("brand-1", plan, NOW);

    expect(result.upserted).toBe(1);
    // The landed re-fire is reported back for the org digest email.
    expect(result.fired.map((c) => c.alertType)).toEqual(["MOMENTUM_DECLINE"]);
    const arg = mockPrisma.creatorTrendAlert.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      brandId: "brand-1",
      creatorId: "creator-1",
      alertType: "MOMENTUM_DECLINE",
      period: "7d",
      cooldownUntil: { lte: NOW }, // conditional on prior state — not trusted from the plan's read
    });
    expect(arg.data.readAt).toBeNull();
    expect(arg.data.dismissedAt).toBeNull();
    expect(arg.data.lastTriggeredAt).toEqual(NOW);
    expect(arg.data.cooldownUntil.getTime()).toBe(NOW.getTime() + 7 * DAY_MS);
    // The guarded update matched — no create needed.
    expect(mockPrisma.creatorTrendAlert.create).not.toHaveBeenCalled();
  });

  it("creates the row when no existing row matches the guard", async () => {
    mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 0 });
    const plan = planWrites([], [cand()], NOW);
    const result = await executeTrendWritePlan("brand-1", plan, NOW);

    expect(result.upserted).toBe(1);
    expect(result.fired).toHaveLength(1);
    expect(mockPrisma.creatorTrendAlert.create).toHaveBeenCalledTimes(1);
    const data = mockPrisma.creatorTrendAlert.create.mock.calls[0][0].data;
    expect(data.brandId).toBe("brand-1");
    expect(data.creatorId).toBe("creator-1");
    expect(data.alertType).toBe("MOMENTUM_DECLINE");
    expect(data.period).toBe("7d");
    expect(data.severity).toBe("WARN");
    expect(data.cooldownUntil.getTime()).toBe(NOW.getTime() + 7 * DAY_MS);
    expect(data.lastTriggeredAt).toEqual(NOW);
  });

  it("a user dismiss landing between the cron's read and write is NOT undone", async () => {
    // Interleaving: the plan read saw the row past cooldown (re-fire allowed),
    // but the user dismissed it before the cron wrote — the dismiss pushed
    // cooldownUntil into the future, so the guarded updateMany matches
    // NOTHING and the follow-up create hits the composite unique (P2002).
    const plan = planWrites([row()], [cand()], NOW);
    mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.creatorTrendAlert.create.mockRejectedValue(uniqueViolation());

    const result = await executeTrendWritePlan("brand-1", plan, NOW);

    // The candidate is skipped — no write ever resets the user's dismissedAt,
    // and the race-skipped candidate is NOT reported as fired (no digest row).
    expect(result).toEqual({ upserted: 0, autoDismissed: 0, fired: [] });
    expect(mockPrisma.creatorTrendAlert.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.creatorTrendAlert.create).toHaveBeenCalledTimes(1);
  });

  it("rethrows non-P2002 create errors (fail-soft happens at the org level)", async () => {
    mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.creatorTrendAlert.create.mockRejectedValue(
      new Error("connection lost"),
    );
    const plan = planWrites([], [cand()], NOW);
    await expect(executeTrendWritePlan("brand-1", plan, NOW)).rejects.toThrow(
      "connection lost",
    );
  });

  it("dismisses inverse-pair rows via a brand-scoped updateMany", async () => {
    const decline = row({ id: "decline-1", alertType: "MOMENTUM_DECLINE" });
    const plan = planWrites(
      [decline],
      [cand({ alertType: "MOMENTUM_SURGE", severity: "WIN" })],
      NOW,
    );
    const result = await executeTrendWritePlan("brand-1", plan, NOW);

    expect(result.autoDismissed).toBe(1);
    expect(mockPrisma.creatorTrendAlert.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["decline-1"] }, brandId: "brand-1", dismissedAt: null },
      data: { dismissedAt: NOW },
    });
  });

  it("performs zero DB calls for an empty plan", async () => {
    const plan = planWrites([], [], NOW);
    const result = await executeTrendWritePlan("brand-1", plan, NOW);
    expect(result).toEqual({ upserted: 0, autoDismissed: 0, fired: [] });
    expect(mockPrisma.creatorTrendAlert.create).not.toHaveBeenCalled();
    expect(mockPrisma.creatorTrendAlert.updateMany).not.toHaveBeenCalled();
  });
});

describe("cadence recovery", () => {
  it("clears both recovered rules only for successfully evaluated creators", () => {
    const rows = [
      row({ id: "cadence", alertType: "CADENCE_COLLAPSE" }),
      row({ id: "dormant", alertType: "GOING_DORMANT", period: "30d" }),
      row({ id: "failed", creatorId: "failed-creator", alertType: "CADENCE_COLLAPSE" }),
      row({ id: "user-dismissed", alertType: "CADENCE_COLLAPSE", dismissedAt: NOW }),
    ];
    expect(planWrites(rows, [], NOW, new Set(["creator-1"])).recoveryDismissIds).toEqual(["cadence", "dormant"]);
    expect(planWrites(rows, [], NOW).recoveryDismissIds).toEqual([]);
  });

  it("keeps an active cadence rule even when its candidate is cooldown-skipped", () => {
    const active = row({ alertType: "CADENCE_COLLAPSE", cooldownUntil: new Date(NOW.getTime() + DAY_MS) });
    const plan = planWrites([active], [cand({ alertType: "CADENCE_COLLAPSE" })], NOW, new Set(["creator-1"]));
    expect(plan.recoveryDismissIds).toEqual([]);
    expect(plan.skippedInCooldown).toBe(1);
  });

  it("does not overwrite a user dismiss racing the recovery write", async () => {
    mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 0 });
    const plan = planWrites([row({ alertType: "CADENCE_COLLAPSE" })], [], NOW, new Set(["creator-1"]));
    const result = await executeTrendWritePlan("brand-1", plan, NOW);
    expect(result.autoDismissed).toBe(0);
    expect(mockPrisma.creatorTrendAlert.updateMany).toHaveBeenLastCalledWith({
      where: { id: { in: ["row-1"] }, brandId: "brand-1", dismissedAt: null },
      data: { dismissedAt: NOW, cooldownUntil: NOW },
    });
  });
});

describe("per-video alert identity", () => {
  const breakout = (over: Partial<CandidateAlert> = {}) => cand({
    alertType: "BREAKOUT_POST", severity: "WIN", period: "7d#tt",
    context: { postId: "tt", postViews: 5000, multiplier: 25 }, videoPostIds: ["ig", "tt"], ...over,
  });

  it("treats a row keyed on ANY copy of the video as the same alert", () => {
    const inCooldown = row({ alertType: "BREAKOUT_POST", period: "7d#ig", cooldownUntil: new Date(NOW.getTime() + DAY_MS) });
    expect(planWrites([inCooldown], [breakout()], NOW)).toMatchObject({ upserts: [], skippedInCooldown: 1 });
    const due = row({ alertType: "BREAKOUT_POST", period: "7d#ig" });
    expect(planWrites([due], [breakout()], NOW).upserts[0].targetPeriod).toBe("7d#ig");
    // Without video ids (another video) the key stays exact.
    expect(planWrites([inCooldown], [breakout({ videoPostIds: undefined })], NOW).upserts).toHaveLength(1);
  });

  it("dismisses a pre-cutover row on a non-representative copy, once, and keeps the rest", () => {
    const before = new Date("2026-11-05T11:59:00Z");
    const rows = [
      row({ id: "fb-copy", alertType: "BREAKOUT_POST", period: "7d#fb", createdAt: before }),
      row({ id: "rep", alertType: "VIRAL_VELOCITY", period: "7d#ig", createdAt: before }),
      row({ id: "new", alertType: "BREAKOUT_POST", period: "7d#fb2", createdAt: new Date("2026-11-05T12:00:00Z") }),
      row({ id: "matched", alertType: "BREAKOUT_POST", period: "7d#tt-old", createdAt: before }),
    ];
    const reps = new Map([["fb", "ig"], ["ig", "ig"], ["fb2", "ig"], ["tt-old", "ig"]]);
    const plan = planWrites(rows, [breakout({ videoPostIds: ["ig", "tt-old"], period: "7d#ig" })], NOW, new Set(), reps);
    expect(plan.autoDismissIds).toEqual(["fb-copy"]);
  });
});
