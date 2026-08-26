/**
 * Minimal unit tests for VA trend persistence planner.
 */
import { describe, it, expect } from "vitest";
import { planWrites } from "@/lib/alerts/va-trends/persist";
import type { CandidateVaAlert } from "@/lib/alerts/va-trends/types";

const NOW = new Date("2026-06-10T06:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function cand(over: Partial<CandidateVaAlert> = {}): CandidateVaAlert {
  return {
    vaId: "va-1",
    alertType: "VA_WARMUP_BACKLOG",
    severity: "WARN",
    period: "7d",
    title: "Warmup queue building up",
    message: "Tasks open",
    context: { warmupTodayPending: 6, assignedCreators: 1 },
    cooldownDays: 7,
    ...over,
  };
}

describe("planWrites (VA)", () => {
  it("CREATEs a candidate with no existing row", () => {
    const plan = planWrites([], [cand()], NOW);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].cooldownUntil.getTime()).toBe(NOW.getTime() + 7 * DAY_MS);
    expect(plan.skippedInCooldown).toBe(0);
  });

  it("skips while existing row is in cooldown", () => {
    const plan = planWrites(
      [
        {
          id: "row-1",
          vaId: "va-1",
          alertType: "VA_WARMUP_BACKLOG",
          period: "7d",
          cooldownUntil: new Date(NOW.getTime() + 3 * DAY_MS),
          dismissedAt: null,
        },
      ],
      [cand()],
      NOW,
    );
    expect(plan.upserts).toHaveLength(0);
    expect(plan.skippedInCooldown).toBe(1);
  });

  it("auto-dismisses VA_QUEUE_CLEARED when VA_WARMUP_BACKLOG fires", () => {
    const plan = planWrites(
      [
        {
          id: "cleared-1",
          vaId: "va-1",
          alertType: "VA_QUEUE_CLEARED",
          period: "7d",
          cooldownUntil: new Date(NOW.getTime() - DAY_MS),
          dismissedAt: null,
        },
      ],
      [cand()],
      NOW,
    );
    expect(plan.autoDismissIds).toEqual(["cleared-1"]);
  });
});
