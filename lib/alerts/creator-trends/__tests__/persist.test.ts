/**
 * Unit tests for the persistence planner (§9.2) — cooldown skip / re-fire /
 * inverse-pair auto-dismiss decisions — plus the thin upsert executor.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  creatorTrendAlert: {
    upsert: vi.fn(),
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
});

describe("executeTrendWritePlan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.creatorTrendAlert.upsert.mockResolvedValue({});
    mockPrisma.creatorTrendAlert.updateMany.mockResolvedValue({ count: 1 });
  });

  it("upserts on the composite unique and resets readAt/dismissedAt on update", async () => {
    const plan = planWrites([], [cand()], NOW);
    const result = await executeTrendWritePlan("brand-1", plan, NOW);

    expect(result.upserted).toBe(1);
    expect(mockPrisma.creatorTrendAlert.upsert).toHaveBeenCalledTimes(1);
    const arg = mockPrisma.creatorTrendAlert.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({
      brandId_creatorId_alertType_period: {
        brandId: "brand-1",
        creatorId: "creator-1",
        alertType: "MOMENTUM_DECLINE",
        period: "7d",
      },
    });
    expect(arg.create.brandId).toBe("brand-1");
    expect(arg.create.severity).toBe("WARN");
    expect(arg.create.cooldownUntil.getTime()).toBe(NOW.getTime() + 7 * DAY_MS);
    expect(arg.update.readAt).toBeNull();
    expect(arg.update.dismissedAt).toBeNull();
    expect(arg.update.lastTriggeredAt).toEqual(NOW);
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
    expect(result).toEqual({ upserted: 0, autoDismissed: 0 });
    expect(mockPrisma.creatorTrendAlert.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.creatorTrendAlert.updateMany).not.toHaveBeenCalled();
  });
});
