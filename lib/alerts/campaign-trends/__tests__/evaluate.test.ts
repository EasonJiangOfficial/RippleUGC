/**
 * Unit tests for the pure campaign-pace evaluator.
 */
import { describe, it, expect } from "vitest";
import { evaluateCampaignTrends } from "@/lib/alerts/campaign-trends/evaluate";
import {
  DEFAULT_THRESHOLDS,
  TREND_ALERT_GROUP,
  TREND_ALERT_SEVERITY,
} from "@/lib/alerts/campaign-trends/catalog";
import type { CampaignDeliverySnapshot } from "@/lib/alerts/campaign-trends/types";

// Well inside the trailing 7-day window measured from NOW (2026-06-04T00:00:00Z).
const NOW = new Date("2026-06-10T12:00:00.000Z");
const OLD_CREATED_AT = new Date("2026-01-01T00:00:00.000Z");

function snap(over: Partial<CampaignDeliverySnapshot> = {}): CampaignDeliverySnapshot {
  return {
    campaignId: "campaign-1",
    campaignName: "Summer Drop",
    dailyVideos: 2, // expected = 2 * 7 = 14, threshold = 14 * 0.5 = 7
    publishedCount: 10, // safely above threshold by default — never fires
    createdAt: OLD_CREATED_AT,
    archivedAt: null,
    ...over,
  };
}

function fired(over: Partial<CampaignDeliverySnapshot> = {}) {
  return evaluateCampaignTrends(snap(over), NOW);
}

describe("evaluateCampaignTrends", () => {
  it("fires UNDER_DELIVERY when publishedCount is below half the expected pace", () => {
    const candidates = fired({ publishedCount: 6 }); // < 7 (threshold)
    expect(candidates.map((c) => c.alertType)).toContain("UNDER_DELIVERY");
    const c = candidates[0];
    expect(c.context.publishedCount).toBe(6);
    expect(c.context.expectedCount).toBe(14);
    expect(c.context.dailyVideos).toBe(2);
  });

  it("does NOT fire when publishedCount is at or above the pace threshold", () => {
    expect(fired({ publishedCount: 8 })).toHaveLength(0);
  });

  it("boundary: exactly at the threshold does NOT fire (strictly-less-than semantics)", () => {
    // dailyVideos=2, windowDays=7, paceRatio=0.5 => threshold === 7 exactly.
    expect(fired({ publishedCount: 7 })).toHaveLength(0);
    // One below the exact boundary DOES fire.
    expect(fired({ publishedCount: 6 }).map((c) => c.alertType)).toContain(
      "UNDER_DELIVERY",
    );
  });

  it("never fires when dailyVideos is 0 (the documented paused convention)", () => {
    expect(fired({ dailyVideos: 0, publishedCount: 0 })).toHaveLength(0);
  });

  it("never fires for an archived campaign", () => {
    expect(
      fired({ archivedAt: new Date("2026-06-01T00:00:00.000Z"), publishedCount: 0 }),
    ).toHaveLength(0);
  });

  it("age gate: a campaign younger than the window never fires", () => {
    // Created right at evaluation time — hasn't had the full window to deliver.
    expect(fired({ createdAt: NOW, publishedCount: 0 })).toHaveLength(0);
  });

  it("age gate boundary: a campaign created exactly at the window start IS eligible", () => {
    const windowStart = new Date("2026-06-04T00:00:00.000Z");
    expect(
      fired({ createdAt: windowStart, publishedCount: 0 }).map((c) => c.alertType),
    ).toContain("UNDER_DELIVERY");
  });

  it("maps severity, group, period, and cooldown from the catalog", () => {
    const [c] = fired({ publishedCount: 0 });
    expect(c.severity).toBe(TREND_ALERT_SEVERITY.UNDER_DELIVERY);
    expect(TREND_ALERT_GROUP.UNDER_DELIVERY).toBe("NEEDS_ATTENTION");
    expect(c.period).toBe("7d");
    expect(c.cooldownDays).toBe(DEFAULT_THRESHOLDS.underDelivery.cooldownDays);
  });

  it("title names the campaign and the shortfall", () => {
    const [c] = fired({ publishedCount: 3 });
    expect(c.title).toContain("Summer Drop");
    expect(c.title).toContain("3");
    expect(c.title).toContain("14");
  });
});
