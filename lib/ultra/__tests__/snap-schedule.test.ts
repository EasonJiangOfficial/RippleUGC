/**
 * lib/ultra/__tests__/snap-schedule.test.ts — Inc 5b CREATE-time VA-grid snap.
 *
 * Realistic coverage:
 *   - Gating: ONLY ULTRA + brand-sponsored campaigns are managed. FREE/PRO/MAX,
 *     ULTRA own/community, and a missing plan are NOT — the caller keeps the raw
 *     client time (byte-identical rail).
 *   - Snap forward to the first free qualifying grid slot.
 *   - 409 (conflict) when the grid horizon is genuinely exhausted.
 *   - Fallback to the requested time on a VA/profile misconfiguration.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const loadCtx = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ultra/schedule-context", () => ({
  loadUltraSnapContext: loadCtx,
}));

import {
  snapUltraScheduledAt,
  isVaGridManaged,
} from "@/lib/ultra/snap-schedule";
import {
  VA_MIN_GAP,
  WARMUP_PRE,
  WARMUP_POST,
  localMinToUtc,
  addCalendarDays,
  type VaShiftProfile,
  type CampaignSlot,
} from "@/lib/va/schedule";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import type { EffectivePlanUser } from "@/lib/plan";

const PACIFIC = "America/Los_Angeles";

const PROFILE: VaShiftProfile = {
  timezone: PACIFIC,
  shiftStartMin: 9 * 60, // 09:00
  shiftEndMin: 17 * 60, // 17:00
  breaks: [],
  vaMinGapMin: VA_MIN_GAP,
  warmupPreMin: WARMUP_PRE,
  warmupPostMin: WARMUP_POST,
};

const CAMPAIGN_C1: CampaignSlot = {
  campaignId: "c1",
  creatorId: "u1",
  dailyVideos: 3, // slots 09:00 / 13:00 / 17:00 PDT
  intervalMin: 240,
  accountKey: "c1",
};

function ultraUser(): EffectivePlanUser {
  return {
    plan: "ULTRA",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  };
}
function planUser(plan: EffectivePlanUser["plan"]): EffectivePlanUser {
  return {
    plan,
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  };
}

const BRAND = { brandId: "b1", brand: { orgType: "BRAND" } };
const COMMUNITY = { brandId: "b1", brand: { orgType: COMMUNITY_ORG_TYPE } };

beforeEach(() => loadCtx.mockReset());

describe("isVaGridManaged — strict gating", () => {
  it("ULTRA + brand-sponsored campaign → managed", () => {
    expect(isVaGridManaged(ultraUser(), BRAND)).toBe(true);
  });

  it("ULTRA + community campaign → NOT managed", () => {
    expect(isVaGridManaged(ultraUser(), COMMUNITY)).toBe(false);
  });

  it("ULTRA + own (no brand) campaign → NOT managed", () => {
    expect(isVaGridManaged(ultraUser(), { brandId: null, brand: null })).toBe(false);
  });

  it("PRO / MAX / FREE + brand campaign → NOT managed", () => {
    expect(isVaGridManaged(planUser("PRO"), BRAND)).toBe(false);
    expect(isVaGridManaged(planUser("MAX"), BRAND)).toBe(false);
    expect(isVaGridManaged(planUser("FREE"), BRAND)).toBe(false);
  });

  it("missing plan user → NOT managed", () => {
    expect(isVaGridManaged(null, BRAND)).toBe(false);
  });
});

describe("snapUltraScheduledAt — snap forward", () => {
  beforeEach(() => {
    loadCtx.mockResolvedValue({
      profile: PROFILE,
      campaigns: [CAMPAIGN_C1],
      placedTimesUtc: [],
      lastPostOnAccountUtc: null,
    });
  });

  it("snaps a pre-shift request up to the 09:00 grid slot (with warmup lead)", async () => {
    // 08:00 PDT = 15:00 UTC on Mon 2026-06-15.
    const now = new Date("2026-06-15T15:00:00.000Z");
    const res = await snapUltraScheduledAt({
      campaignId: "c1",
      creatorUserId: "u1",
      requestedAt: now,
      now,
    });
    expect("slot" in res).toBe(true);
    const slot = (res as { slot: Date }).slot;
    // 09:00 PDT = 16:00 UTC, ±3 min deterministic jitter.
    const nineAm = new Date("2026-06-15T16:00:00.000Z").getTime();
    expect(Math.abs(slot.getTime() - nineAm)).toBeLessThanOrEqual(3 * 60_000);
  });

  it("skips a too-close slot and lands on the next one (13:00)", async () => {
    // 08:57 PDT = 15:57 UTC — 09:00 (16:00Z) can no longer fit the 10-min warmup
    // lead + 5-min buffer, so it snaps to the 13:00 slot (20:00Z).
    const now = new Date("2026-06-15T15:57:00.000Z");
    const res = await snapUltraScheduledAt({
      campaignId: "c1",
      creatorUserId: "u1",
      requestedAt: now,
      now,
    });
    const slot = (res as { slot: Date }).slot;
    const onePm = new Date("2026-06-15T20:00:00.000Z").getTime();
    expect(Math.abs(slot.getTime() - onePm)).toBeLessThanOrEqual(3 * 60_000);
  });

  it("snaps a far-future request forward to that day's grid, not the raw minute", async () => {
    const now = new Date("2026-06-15T15:00:00.000Z");
    // Requested 10:37 PDT on Wed 2026-06-17 → snaps to the 13:00 slot that day.
    const requestedAt = localMinToUtc({ year: 2026, month: 6, day: 17 }, 10 * 60 + 37, PACIFIC);
    const res = await snapUltraScheduledAt({
      campaignId: "c1",
      creatorUserId: "u1",
      requestedAt,
      now,
    });
    const slot = (res as { slot: Date }).slot;
    const onePmWed = localMinToUtc({ year: 2026, month: 6, day: 17 }, 13 * 60, PACIFIC).getTime();
    expect(Math.abs(slot.getTime() - onePmWed)).toBeLessThanOrEqual(3 * 60_000);
  });
});

describe("snapUltraScheduledAt — conflict (409)", () => {
  it("returns { conflict: true } when every grid slot is occupied across the horizon", async () => {
    // dailyVideos 1 → a single 09:00 slot per day. Block that slot on every day
    // in the 15-day horizon so no slot ever qualifies (VA stagger collision).
    const blocked: Date[] = [];
    for (let d = 0; d <= 15; d++) {
      blocked.push(
        localMinToUtc(addCalendarDays({ year: 2026, month: 6, day: 15 }, d), 9 * 60, PACIFIC),
      );
    }
    loadCtx.mockResolvedValue({
      profile: PROFILE,
      campaigns: [{ ...CAMPAIGN_C1, dailyVideos: 1, intervalMin: 240 }],
      placedTimesUtc: blocked,
      lastPostOnAccountUtc: null,
    });
    const now = new Date("2026-06-15T14:00:00.000Z");
    const res = await snapUltraScheduledAt({
      campaignId: "c1",
      creatorUserId: "u1",
      requestedAt: now,
      now,
    });
    expect(res).toEqual({ conflict: true });
  });
});

describe("snapUltraScheduledAt — fallback (non-conflict errors keep the request)", () => {
  it("keeps the requested time when the campaign has no grid (misconfig)", async () => {
    // Empty roster → buildDayGrids returns no grid for c1 → onBrandApproval
    // throws a PLAIN Error (not NoQualifyingSlotError). That must fall back to
    // the requested time, never a 409.
    loadCtx.mockResolvedValue({
      profile: PROFILE,
      campaigns: [],
      placedTimesUtc: [],
      lastPostOnAccountUtc: null,
    });
    const now = new Date("2026-06-15T15:00:00.000Z");
    const requestedAt = new Date("2026-06-15T18:30:00.000Z");
    const res = await snapUltraScheduledAt({
      campaignId: "c1",
      creatorUserId: "u1",
      requestedAt,
      now,
    });
    expect(res).toEqual({ slot: requestedAt });
  });

  it("does NOT convert a plain misconfig error into a 409 conflict", async () => {
    loadCtx.mockResolvedValue({
      profile: PROFILE,
      campaigns: [],
      placedTimesUtc: [],
      lastPostOnAccountUtc: null,
    });
    const now = new Date("2026-06-15T15:00:00.000Z");
    const requestedAt = new Date("2026-06-15T18:30:00.000Z");
    const res = await snapUltraScheduledAt({
      campaignId: "c1",
      creatorUserId: "u1",
      requestedAt,
      now,
    });
    expect("conflict" in res).toBe(false);
  });
});
