/**
 * Unit tests for the campaign-trend persistence planner (planWrites).
 */
import { describe, it, expect } from "vitest";
import { planWrites } from "@/lib/alerts/campaign-trends/persist";
import type { CandidateCampaignAlert } from "@/lib/alerts/campaign-trends/types";

const NOW = new Date("2026-06-10T06:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function cand(over: Partial<CandidateCampaignAlert> = {}): CandidateCampaignAlert {
  return {
    campaignId: "campaign-1",
    alertType: "UNDER_DELIVERY",
    severity: "WARN",
    period: "7d",
    title: "Campaign X delivered 3 of 14 expected videos this week",
    message: "Behind pace",
    context: { publishedCount: 3, expectedCount: 14, dailyVideos: 2 },
    cooldownDays: 7,
    ...over,
  };
}

describe("planWrites (campaign)", () => {
  it("CREATEs a candidate with no existing row", () => {
    const plan = planWrites([], [cand()], NOW);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].cooldownUntil.getTime()).toBe(NOW.getTime() + 7 * DAY_MS);
    expect(plan.skippedInCooldown).toBe(0);
  });

  it("skips with ZERO writes while an existing row is in cooldown", () => {
    const plan = planWrites(
      [
        {
          id: "row-1",
          campaignId: "campaign-1",
          alertType: "UNDER_DELIVERY",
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
    expect(plan.autoDismissIds).toHaveLength(0);
  });

  it("re-fires once cooldown has expired", () => {
    const plan = planWrites(
      [
        {
          id: "row-1",
          campaignId: "campaign-1",
          alertType: "UNDER_DELIVERY",
          period: "7d",
          cooldownUntil: new Date(NOW.getTime() - DAY_MS), // expired
          dismissedAt: null,
        },
      ],
      [cand()],
      NOW,
    );
    expect(plan.upserts).toHaveLength(1);
    expect(plan.skippedInCooldown).toBe(0);
  });

  it("dedupes multiple candidates for the same campaign/type/period to the strongest one", () => {
    const plan = planWrites(
      [],
      [
        cand({ context: { publishedCount: 5, expectedCount: 14, dailyVideos: 2 } }),
        cand({ context: { publishedCount: 1, expectedCount: 14, dailyVideos: 2 } }),
      ],
      NOW,
    );
    expect(plan.upserts).toHaveLength(1);
    // "Strongest" = largest magnitude on the first present numeric key —
    // publishedCount here, so the 5-published candidate wins (dedup is by
    // magnitude, not severity of shortfall — documents the existing
    // strength-selection convention shared with editor/va-trends).
    expect(plan.upserts[0].candidate.context.publishedCount).toBe(5);
  });

  it("is idempotent: re-running planWrites against its own output plans zero NEW upserts once persisted", () => {
    const first = planWrites([], [cand()], NOW);
    expect(first.upserts).toHaveLength(1);

    // Simulate the row that executeTrendWritePlan would have created.
    const persistedRow = {
      id: "row-1",
      campaignId: "campaign-1",
      alertType: "UNDER_DELIVERY",
      period: "7d",
      cooldownUntil: first.upserts[0].cooldownUntil,
      dismissedAt: null,
    };
    const second = planWrites([persistedRow], [cand()], NOW);
    expect(second.upserts).toHaveLength(0);
    expect(second.skippedInCooldown).toBe(1);
  });
});
