/**
 * lib/ultra/__tests__/snap-schedule.adversarial.test.ts — Inc 5b merge-gate.
 *
 * INDEPENDENT adversarial coverage written by the merge gate (NOT the increment
 * author), targeting the exact failure modes the author's own suite could have
 * glossed over:
 *   - a requested time in the PAST must anchor at NOW, never snap into the past;
 *   - a requested time landing EXACTLY on a grid minute is NOT returned verbatim
 *     — the warmup lead forces it forward to the next qualifying slot (the doc
 *     comment's "honored verbatim" is aspirational; the real, safe behavior is
 *     "always a valid future grid slot");
 *   - the 14-day (MAX_OVERFLOW_DAYS) horizon exhaustion returns EXACTLY
 *     { conflict: true } — no throw, no silent past slot;
 *   - the ULTRA/brand gate never opens for a non-ULTRA plan (mutation anchor for
 *     the "isVaGridManaged returns true for PRO" check).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const loadCtx = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ultra/schedule-context", () => ({
  loadUltraSnapContext: loadCtx,
}));

import { snapUltraScheduledAt, isVaGridManaged } from "@/lib/ultra/snap-schedule";
import {
  VA_MIN_GAP,
  WARMUP_PRE,
  WARMUP_POST,
  localMinToUtc,
  addCalendarDays,
  type VaShiftProfile,
  type CampaignSlot,
} from "@/lib/va/schedule";
import type { ManagedCreator } from "@/lib/va/managed-creator";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const PACIFIC = "America/Los_Angeles";
const JITTER_MS = 3 * 60_000;
// onBrandApproval's fill horizon is MAX_OVERFLOW_DAYS = 14 (lib/va/schedule/
// types.ts). It is intentionally NOT re-exported from the barrel, so block one
// day PAST it to guarantee exhaustion regardless of the exact bound.
const BLOCK_THROUGH_DAY = 15;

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
  dailyVideos: 3, // 09:00 / 13:00 / 17:00 PDT
  intervalMin: 240,
  accountKey: "c1",
};

/** ON the staff roster — holds a VaAssignment. */
function rostered(): ManagedCreator {
  return { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS };
}
/** NOT on the roster — the shape every paying PRO/MAX creator has. */
function unrostered(): ManagedCreator {
  return { managedByVa: null };
}

beforeEach(() => {
  loadCtx.mockReset();
  loadCtx.mockResolvedValue({
    profile: PROFILE,
    campaigns: [CAMPAIGN_C1],
    placedTimesUtc: [],
    lastPostOnAccountUtc: null,
  });
});

describe("snapUltraScheduledAt — a PAST requested time anchors at NOW", () => {
  it("never returns a slot before NOW when the request is yesterday", async () => {
    // NOW = Mon 2026-06-15 08:00 PDT (15:00 UTC). Request = Sun 2026-06-14
    // 13:00 PDT (yesterday, 20:00 UTC on the 14th) — in the past.
    const now = new Date("2026-06-15T15:00:00.000Z");
    const requestedAt = new Date("2026-06-14T20:00:00.000Z");
    const res = await snapUltraScheduledAt({
      campaignId: "c1",
      creatorUserId: "u1",
      requestedAt,
      now,
    });
    expect("slot" in res).toBe(true);
    const slot = (res as { slot: Date }).slot;
    // The load-bearing assertion: the assigned slot is strictly in the FUTURE.
    expect(slot.getTime()).toBeGreaterThan(now.getTime());
    // Concretely: today's (06-15) 09:00 PDT grid slot = 16:00 UTC (±jitter),
    // NOT yesterday's 13:00/17:00 slots. If the anchor were `requestedAt`, this
    // would resolve to a 06-14 slot — a past instant.
    const todayNine = new Date("2026-06-15T16:00:00.000Z").getTime();
    expect(Math.abs(slot.getTime() - todayNine)).toBeLessThanOrEqual(JITTER_MS);
  });
});

describe("snapUltraScheduledAt — a request ON a grid minute is NOT honored verbatim", () => {
  it("advances past the exact grid minute (warmup lead) to the next qualifying slot", async () => {
    // NOW = 08:00 PDT so there is plenty of lead. Request = EXACTLY 13:00 PDT
    // (20:00 UTC), which is a real grid minute. Because the 10-min warmup + 5-min
    // buffer cannot complete BEFORE 13:00 when the anchor is already 13:00, the
    // 13:00 slot fails and the fill advances to 17:00 PDT (00:00 UTC next day).
    const now = new Date("2026-06-15T15:00:00.000Z"); // 08:00 PDT Mon
    const requestedAt = localMinToUtc({ year: 2026, month: 6, day: 15 }, 13 * 60, PACIFIC);
    const res = await snapUltraScheduledAt({
      campaignId: "c1",
      creatorUserId: "u1",
      requestedAt,
      now,
    });
    const slot = (res as { slot: Date }).slot;
    // NOT byte-identical to the requested grid minute.
    expect(slot.getTime()).not.toBe(requestedAt.getTime());
    // Lands on the 17:00 PDT slot, not 13:00 — snapped strictly forward.
    const fivePm = localMinToUtc({ year: 2026, month: 6, day: 15 }, 17 * 60, PACIFIC).getTime();
    expect(Math.abs(slot.getTime() - fivePm)).toBeLessThanOrEqual(JITTER_MS);
    // And it clears the requested minute by at least (warmupPre − jitter).
    expect(slot.getTime()).toBeGreaterThan(requestedAt.getTime());
  });
});

describe("snapUltraScheduledAt — full 14-day horizon exhaustion → { conflict: true }", () => {
  it("returns exactly { conflict: true } (not a throw, not a past slot) when every day is blocked", async () => {
    // dailyVideos 1 → one 09:00 PDT slot per day. Occupy that minute on every
    // day across the ENTIRE MAX_OVERFLOW_DAYS horizon (0..14 inclusive) so the
    // VA-stagger predicate rejects all of them.
    const blocked: Date[] = [];
    for (let d = 0; d <= BLOCK_THROUGH_DAY; d++) {
      blocked.push(
        localMinToUtc(addCalendarDays({ year: 2026, month: 6, day: 15 }, d), 9 * 60, PACIFIC),
      );
    }
    loadCtx.mockResolvedValue({
      profile: PROFILE,
      campaigns: [{ ...CAMPAIGN_C1, dailyVideos: 1 }],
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
    // Exhaustiveness of the shape: no `slot` key leaked alongside conflict.
    expect("slot" in res).toBe(false);
  });

  it("one free day INSIDE the horizon avoids the conflict (proves the block is what triggers it)", async () => {
    // Same as above but leave day 7's 09:00 slot open → must resolve, not 409.
    const blocked: Date[] = [];
    for (let d = 0; d <= BLOCK_THROUGH_DAY; d++) {
      if (d === 7) continue; // leave one qualifying slot
      blocked.push(
        localMinToUtc(addCalendarDays({ year: 2026, month: 6, day: 15 }, d), 9 * 60, PACIFIC),
      );
    }
    loadCtx.mockResolvedValue({
      profile: PROFILE,
      campaigns: [{ ...CAMPAIGN_C1, dailyVideos: 1 }],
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
    expect("slot" in res).toBe(true);
    const slot = (res as { slot: Date }).slot;
    const day7Nine = localMinToUtc(
      addCalendarDays({ year: 2026, month: 6, day: 15 }, 7),
      9 * 60,
      PACIFIC,
    ).getTime();
    expect(Math.abs(slot.getTime() - day7Nine)).toBeLessThanOrEqual(JITTER_MS);
  });
});

describe("isVaGridManaged — gate stays closed off-roster (mutation anchor)", () => {
  it("an UNROSTERED creator + brand campaign is NOT managed (spec Q17: the gate is membership, never the plan)", () => {
    expect(
      isVaGridManaged(unrostered(), { brandId: "b1", brand: { orgType: "BRAND" } }),
    ).toBe(false);
    // And the positive control so the assertion above can actually fail on a mutation.
    expect(
      isVaGridManaged(rostered(), { brandId: "b1", brand: { orgType: "BRAND" } }),
    ).toBe(true);
  });
});
