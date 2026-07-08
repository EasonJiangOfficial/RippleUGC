/**
 * lib/ultra/__tests__/schedule-context-vaprofile.test.ts — FIX 2 regression.
 *
 * loadUltraScheduleContext must REQUIRE a VaProfile row and REJECT a malformed
 * `workingHours` rather than silently fall open to the default 09:00–17:00 shift
 * (which would post a VA's videos on the wrong hours with no alert). Only the
 * explicit `workingHours: null` (a configured VA opting into the global default
 * hours) is an allowed fallback.
 *
 *   - no VaProfile row            → THROWS (dispatch → alert, post stays held).
 *   - malformed workingHours      → THROWS (bad HH:MM / start >= end).
 *   - workingHours: null + a row  → default 09:00–17:00 hours, NO throw.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const p = vi.hoisted(() => ({
  scheduledPostFindUnique: vi.fn(),
  scheduledPostFindMany: vi.fn(),
  scheduledPostFindFirst: vi.fn(),
  vaAssignmentFindUnique: vi.fn(),
  vaAssignmentFindMany: vi.fn(),
  vaProfileFindUnique: vi.fn(),
  campaignFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findUnique: (...a: unknown[]) => p.scheduledPostFindUnique(...a),
      findMany: (...a: unknown[]) => p.scheduledPostFindMany(...a),
      findFirst: (...a: unknown[]) => p.scheduledPostFindFirst(...a),
    },
    vaAssignment: {
      findUnique: (...a: unknown[]) => p.vaAssignmentFindUnique(...a),
      findMany: (...a: unknown[]) => p.vaAssignmentFindMany(...a),
    },
    vaProfile: { findUnique: (...a: unknown[]) => p.vaProfileFindUnique(...a) },
    campaign: { findMany: (...a: unknown[]) => p.campaignFindMany(...a) },
  },
}));

import {
  loadUltraScheduleContext,
  buildShiftProfile,
} from "@/lib/ultra/schedule-context";
import { WARMUP_PRE, WARMUP_POST } from "@/lib/va/schedule";

const POST_ID = "post-1";
const CREATOR = "creator-1";
const VA = "va-1";
const CAMPAIGN = "camp-1";
const NOW = new Date("2026-07-08T15:00:00.000Z");

/** Wire every read EXCEPT vaProfile (each test sets that to exercise the branch). */
function wireContextExceptProfile(): void {
  p.scheduledPostFindUnique.mockResolvedValue({
    id: POST_ID,
    userId: CREATOR,
    campaignId: CAMPAIGN,
  });
  p.vaAssignmentFindUnique.mockResolvedValue({ vaUserId: VA, vpnRegion: null });
  p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: CREATOR }]);
  p.campaignFindMany.mockResolvedValue([
    { id: CAMPAIGN, userId: CREATOR, dailyVideos: 3, postIntervalMin: 120 },
  ]);
  p.scheduledPostFindMany.mockResolvedValue([]);
  p.scheduledPostFindFirst.mockResolvedValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  wireContextExceptProfile();
});

// ─── loadUltraScheduleContext: require the row, reject malformed hours ──────────
describe("loadUltraScheduleContext — VaProfile is required (no silent fail-open)", () => {
  it("THROWS when the assigned VA has no VaProfile row", async () => {
    p.vaProfileFindUnique.mockResolvedValue(null);
    await expect(loadUltraScheduleContext(POST_ID, NOW)).rejects.toThrow(
      /no VaProfile row/i,
    );
  });

  it("THROWS on malformed workingHours (out-of-range HH:MM '25:00')", async () => {
    p.vaProfileFindUnique.mockResolvedValue({
      timezone: "America/Los_Angeles",
      workingHours: { start: "25:00", end: "17:00" },
    });
    await expect(loadUltraScheduleContext(POST_ID, NOW)).rejects.toThrow(
      /malformed VaProfile.workingHours/i,
    );
  });

  it("THROWS on malformed workingHours (start >= end)", async () => {
    p.vaProfileFindUnique.mockResolvedValue({
      timezone: "America/Los_Angeles",
      workingHours: { start: "18:00", end: "09:00" },
    });
    await expect(loadUltraScheduleContext(POST_ID, NOW)).rejects.toThrow(
      /malformed VaProfile.workingHours/i,
    );
  });

  it("uses the DEFAULT 09:00–17:00 shift (no throw) when workingHours is null but the row EXISTS", async () => {
    p.vaProfileFindUnique.mockResolvedValue({
      timezone: "America/Los_Angeles",
      workingHours: null,
    });

    const ctx = await loadUltraScheduleContext(POST_ID, NOW);

    expect(ctx.profile.shiftStartMin).toBe(9 * 60); // 09:00
    expect(ctx.profile.shiftEndMin).toBe(17 * 60); // 17:00
    expect(ctx.profile.warmupPreMin).toBe(WARMUP_PRE);
    expect(ctx.profile.warmupPostMin).toBe(WARMUP_POST);
    expect(ctx.profile.timezone).toBe("America/Los_Angeles");
    expect(ctx.vaUserId).toBe(VA);
  });
});

// ─── buildShiftProfile: the throwing validation in isolation ────────────────────
describe("buildShiftProfile — throwing validation", () => {
  it("throws on a malformed HH:MM rather than defaulting", () => {
    expect(() =>
      buildShiftProfile({ timezone: "UTC", workingHours: { start: "9:00", end: "17:00" } }),
    ).toThrow(/malformed VaProfile.workingHours/i);
  });

  it("throws on start >= end rather than defaulting", () => {
    expect(() =>
      buildShiftProfile({ timezone: "UTC", workingHours: { start: "17:00", end: "17:00" } }),
    ).toThrow(/malformed VaProfile.workingHours/i);
  });

  it("null workingHours → default hours (the ONLY allowed fallback)", () => {
    const profile = buildShiftProfile({ timezone: "UTC", workingHours: null });
    expect(profile.shiftStartMin).toBe(9 * 60);
    expect(profile.shiftEndMin).toBe(17 * 60);
    expect(profile.breaks).toEqual([]);
  });

  it("valid workingHours → parsed shift with overrides honored", () => {
    const profile = buildShiftProfile({
      timezone: "UTC",
      workingHours: { start: "08:30", end: "16:30", prePostScrollMin: 20, postPostScrollMin: 8 },
    });
    expect(profile.shiftStartMin).toBe(8 * 60 + 30);
    expect(profile.shiftEndMin).toBe(16 * 60 + 30);
    expect(profile.warmupPreMin).toBe(20);
    expect(profile.warmupPostMin).toBe(8);
  });
});
