/**
 * lib/ultra/__tests__/snap-schedule.test.ts — Inc 5b CREATE-time VA-grid snap.
 *
 * Realistic coverage:
 *   - Gating: EVERY ROSTERED creator's post is managed (brand, community, or own
 *     campaign alike — staff fulfilment is Ripple's own creator offer, not a
 *     brand concept). Spec Q17 deleted the ULTRA tier this used to spell as a
 *     plan check; the gate is now roster MEMBERSHIP (`managedByVa`). An
 *     UNROSTERED creator — including a paying PRO/MAX one — is NOT managed and
 *     keeps the raw client time (byte-identical rail).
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
import type { ManagedCreator } from "@/lib/va/managed-creator";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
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

/** A creator ON the staff roster (holds a VaAssignment). */
function rosteredCreator(): ManagedCreator {
  return { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS };
}
/** A creator NOT on the roster — the shape every paying PRO/MAX creator has. */
function unrosteredCreator(): ManagedCreator {
  return { managedByVa: null };
}

const BRAND = { brandId: "b1", brand: { orgType: "BRAND" } };
const COMMUNITY = { brandId: "b1", brand: { orgType: COMMUNITY_ORG_TYPE } };

beforeEach(() => loadCtx.mockReset());

describe("isVaGridManaged — membership-only gating (brand coupling retired)", () => {
  // TEST 12 (both directions). The predicate is now the creator's ROSTER
  // MEMBERSHIP alone; the campaign's brand shape is irrelevant. A rostered
  // creator's community/own post is grid-managed exactly like a brand post.
  it("rostered + brand-sponsored campaign → managed", () => {
    expect(isVaGridManaged(rosteredCreator(), BRAND)).toBe(true);
  });

  it("rostered + community campaign → NOW managed (was NOT, pre-debrand)", () => {
    expect(isVaGridManaged(rosteredCreator(), COMMUNITY)).toBe(true);
  });

  it("rostered + own (no brand) campaign → NOW managed (was NOT, pre-debrand)", () => {
    expect(isVaGridManaged(rosteredCreator(), { brandId: null, brand: null })).toBe(
      true,
    );
  });

  it("rostered with no campaign argument → still managed (membership-only decision)", () => {
    expect(isVaGridManaged(rosteredCreator())).toBe(true);
  });

  it("Q17 ANCHOR — an UNROSTERED creator is never managed, whatever the campaign", () => {
    // This is the load-bearing case for spec Q17. Production has 140 PRO/MAX
    // rows and ZERO VaAssignment rows: if this predicate were widened to a plan
    // check, every one of those creators' posts would be forced onto a VA grid
    // that has no VA, and `snapUltraScheduledAt` would start rewriting the times
    // they picked. Membership keeps that population on the raw client rail.
    expect(isVaGridManaged(unrosteredCreator(), BRAND)).toBe(false);
    expect(isVaGridManaged(unrosteredCreator(), COMMUNITY)).toBe(false);
    expect(isVaGridManaged(unrosteredCreator(), { brandId: null, brand: null })).toBe(
      false,
    );
    expect(isVaGridManaged(unrosteredCreator())).toBe(false);
  });

  it("missing creator row → NOT managed (fail-closed)", () => {
    expect(isVaGridManaged(null, BRAND)).toBe(false);
    expect(isVaGridManaged(undefined, BRAND)).toBe(false);
    // An omitted relation (a narrower select) reads as unmanaged, never managed.
    expect(isVaGridManaged({}, BRAND)).toBe(false);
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

describe("snapUltraScheduledAt — PAUSED campaign (E3: absent from the VA roster)", () => {
  // `loadVaRosterCampaignSlots` drops a managed brand campaign when
  // dailyVideos = 0 (paused), so the campaign is ABSENT from ctx.campaigns. The
  // OLD behavior let onBrandApproval throw a plain error → `fallback` → the
  // create routes persisted AND enqueued the RAW creator-chosen time on a paused
  // campaign (never intended). It must now surface an explicit `paused` HOLD —
  // never a raw-time slot, never a 409 conflict, never an admin capacity alert.
  it("returns { paused: true } when the campaign is absent from the roster (empty roster)", async () => {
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
    expect(res).toEqual({ paused: true });
    // Load-bearing: the raw client time is NEVER returned for a paused campaign,
    // and it is NOT misreported as a horizon-exhaustion conflict.
    expect("slot" in res).toBe(false);
    expect("conflict" in res).toBe(false);
  });

  it("detects pause PER-CAMPAIGN: a roster holding OTHER campaigns but not this one still holds", async () => {
    // The VA also manages an ACTIVE sibling campaign (c-other), but THIS campaign
    // (c1) is paused → absent. Proves the detection is a per-campaign membership
    // check, not merely an empty-roster shortcut.
    loadCtx.mockResolvedValue({
      profile: PROFILE,
      campaigns: [{ ...CAMPAIGN_C1, campaignId: "c-other", accountKey: "c-other" }],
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
    expect(res).toEqual({ paused: true });
  });
});

// NOTE: the "missing VA / no VaProfile → fallback (requested time kept)" contract
// that E3 explicitly PRESERVES is covered at the helper level in
// lib/ultra/__tests__/slot-serialization.adversarial.test.ts ("no-VA creator →
// fallback"), where the REAL loadUltraSnapContext throws from PRODUCTION code and
// snapCore's first catch handles it. Forcing that throw from a MOCK here trips
// vitest v4's test-originated-error guard (the production onBrandApproval throw
// the old empty-roster tests relied on did not), so the assertion lives there.
