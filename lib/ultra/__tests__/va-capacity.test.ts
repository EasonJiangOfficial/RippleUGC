/**
 * lib/ultra/__tests__/va-capacity.test.ts
 *
 * checkVaCapacity must run the shared Inc-1 capacityGuard over the roster a
 * proposed edit WOULD produce and reject when it doesn't fit — distinguishing
 * over-time (timeFeasible=false) from phase-infeasible (phaseFeasible=false).
 * Also pins cross-VA override isolation: an override for a campaign owned by a
 * creator this VA does NOT manage must NOT count against them.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const p = vi.hoisted(() => ({
  vaAssignmentFindMany: vi.fn(),
  vaProfileFindUnique: vi.fn(),
  campaignFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    vaAssignment: { findMany: (...a: unknown[]) => p.vaAssignmentFindMany(...a) },
    vaProfile: { findUnique: (...a: unknown[]) => p.vaProfileFindUnique(...a) },
    campaign: { findMany: (...a: unknown[]) => p.campaignFindMany(...a) },
  },
}));

import {
  checkVaCapacity,
  capacityRejectionMessage,
  MissingVaProfileError,
} from "@/lib/ultra/va-capacity";

import { ENTITLED_MANAGED_CREATOR } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
// A short 2-hour shift (09:00–11:00 = 120 usable min) makes the time budget easy
// to blow past: each campaign-video costs VA_MIN_GAP (15) min.
const SHORT_SHIFT = {
  timezone: "America/Los_Angeles",
  workingHours: { start: "09:00", end: "11:00" },
};

function campaign(
  id: string,
  userId: string,
  dailyVideos: number,
  postIntervalMin = 120,
) {
  // The user relation is what loadVaRosterCampaignSlots evaluates the
  // entitlement half of the fulfilment gate against (lib/va/managed-creator.ts).
  return { id, userId, dailyVideos, postIntervalMin, user: ENTITLED_MANAGED_CREATOR };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("checkVaCapacity — time feasibility", () => {
  it("passes a roster that fits the shift", async () => {
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue(SHORT_SHIFT);
    // 120 usable min / 15 per video = up to 8 videos. Two campaigns at 2 videos
    // each = 4 videos = 60 min. Distinct offsets 0/15, interval 120 ⇒ phase OK.
    p.campaignFindMany.mockResolvedValue([
      campaign("camp_a", "c1", 2),
      campaign("camp_b", "c1", 2),
    ]);
    const report = await checkVaCapacity("va_1");
    expect(report.ok).toBe(true);
    expect(report.timeFeasible).toBe(true);
    expect(report.phaseFeasible).toBe(true);
    expect(report.usableMinutes).toBe(120);
    expect(report.requiredMinutes).toBe(60);
  });

  it("rejects over-capacity and the message names the over-time reason", async () => {
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue(SHORT_SHIFT);
    // 3 campaigns × 4 videos = 12 videos × 15 = 180 min > 120 usable.
    p.campaignFindMany.mockResolvedValue([
      campaign("camp_a", "c1", 4),
      campaign("camp_b", "c1", 4),
      campaign("camp_c", "c1", 4),
    ]);
    const report = await checkVaCapacity("va_1");
    expect(report.ok).toBe(false);
    expect(report.timeFeasible).toBe(false);
    expect(report.requiredMinutes).toBe(180);
    expect(capacityRejectionMessage(report)).toContain("over shift capacity");
  });
});

describe("checkVaCapacity — phase feasibility", () => {
  it("rejects a phase-infeasible roster (offsets wrap into a collision)", async () => {
    // 9 campaigns × 15-min offset = 135 min > 120-min interval ⇒ offset_i wraps
    // past a full cadence and collides. Keep each at 1 video so TIME is fine but
    // PHASE is not, isolating the phaseFeasible flag. Use a long shift so time
    // never binds.
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue({
      timezone: "America/Los_Angeles",
      workingHours: { start: "06:00", end: "22:00" },
    });
    p.campaignFindMany.mockResolvedValue(
      Array.from({ length: 9 }, (_, i) => campaign(`camp_${i}`, "c1", 1, 120)),
    );
    const report = await checkVaCapacity("va_1");
    expect(report.timeFeasible).toBe(true);
    expect(report.phaseFeasible).toBe(false);
    expect(report.ok).toBe(false);
    expect(capacityRejectionMessage(report)).toContain("phase-infeasible");
  });
});

describe("checkVaCapacity — overrideCampaigns", () => {
  it("applies a dailyVideos override to push a fitting roster over capacity", async () => {
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue(SHORT_SHIFT);
    p.campaignFindMany.mockResolvedValue([campaign("camp_a", "c1", 2)]); // 30 min, fits
    const report = await checkVaCapacity("va_1", {
      overrideCampaigns: [
        { campaignId: "camp_a", creatorId: "c1", dailyVideos: 10, intervalMin: 120, accountKey: "camp_a" },
      ],
    });
    expect(report.requiredMinutes).toBe(150); // 10 × 15
    expect(report.timeFeasible).toBe(false);
    expect(report.ok).toBe(false);
  });

  it("ignores an override for a creator this VA does NOT manage (cross-VA isolation)", async () => {
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue(SHORT_SHIFT);
    p.campaignFindMany.mockResolvedValue([campaign("camp_a", "c1", 2)]); // 30 min
    const report = await checkVaCapacity("va_1", {
      overrideCampaigns: [
        // owned by c99, NOT in va_1's roster → must be dropped
        { campaignId: "other", creatorId: "c99", dailyVideos: 50, intervalMin: 120, accountKey: "other" },
      ],
    });
    expect(report.requiredMinutes).toBe(30);
    expect(report.ok).toBe(true);
  });

  it("adds a currently-0 campaign via override (the gt:0 roster filter would miss it)", async () => {
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue(SHORT_SHIFT);
    // roster load excludes the 0-video campaign, so campaignFindMany returns none
    p.campaignFindMany.mockResolvedValue([]);
    const report = await checkVaCapacity("va_1", {
      overrideCampaigns: [
        { campaignId: "camp_z", creatorId: "c1", dailyVideos: 12, intervalMin: 120, accountKey: "camp_z" },
      ],
    });
    expect(report.requiredMinutes).toBe(180); // 12 × 15, now counted
    expect(report.timeFeasible).toBe(false);
  });

  it("guards against the DEFAULT shift when the VA has no VaProfile row", async () => {
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue(null); // no profile → default 09:00–17:00
    p.campaignFindMany.mockResolvedValue([campaign("camp_a", "c1", 2)]);
    const report = await checkVaCapacity("va_1");
    expect(report.usableMinutes).toBe(480); // 8h default shift
    expect(report.ok).toBe(true);
  });
});

describe("checkVaCapacity — requireProfile (mutating callers)", () => {
  it("THROWS MissingVaProfileError when requireProfile and the VA has no profile", async () => {
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue(null); // missing profile
    p.campaignFindMany.mockResolvedValue([campaign("camp_a", "c1", 2)]);
    await expect(
      checkVaCapacity("va_1", { requireProfile: true }),
    ).rejects.toBeInstanceOf(MissingVaProfileError);
    // Must NOT silently accept a roster dispatch would reject on the missing row.
  });

  it("does NOT throw when requireProfile and a real profile exists", async () => {
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.vaProfileFindUnique.mockResolvedValue(SHORT_SHIFT);
    p.campaignFindMany.mockResolvedValue([campaign("camp_a", "c1", 2)]);
    const report = await checkVaCapacity("va_1", { requireProfile: true });
    expect(report.ok).toBe(true);
    expect(report.usableMinutes).toBe(120);
  });
});

describe("checkVaCapacity — the shift is PER-VA, not system-wide", () => {
  // The "not system wide" core: two VAs with the SAME roster but DIFFERENT shifts
  // must produce DIFFERENT capacity verdicts. If a consumer read a shared/global
  // shift instead of each VA's own VaProfile.workingHours, both would return the
  // same usableMinutes and this test would fail (mutation-smoke target).
  it("two VAs, identical roster, different shifts → different verdicts", async () => {
    // Identical roster for BOTH VAs: one creator, one campaign at 4 videos/day.
    // 4 × VA_MIN_GAP(15) = 60 required minutes.
    p.vaAssignmentFindMany.mockResolvedValue([{ creatorUserId: "c1" }]);
    p.campaignFindMany.mockResolvedValue([campaign("camp_a", "c1", 4)]);
    // The ONLY difference is each VA's own shift, read per-VA by vaUserId.
    p.vaProfileFindUnique.mockImplementation(
      (args: { where: { vaUserId: string } }) =>
        Promise.resolve(
          args.where.vaUserId === "va_tight"
            ? { timezone: "America/Los_Angeles", workingHours: { start: "09:00", end: "09:30" } } // 30 usable
            : { timezone: "America/Los_Angeles", workingHours: { start: "09:00", end: "17:00" } }, // 480 usable
        ),
    );

    const tight = await checkVaCapacity("va_tight");
    const roomy = await checkVaCapacity("va_roomy");

    // Same roster (60 required), but the per-VA shift flips the verdict.
    expect(tight.usableMinutes).toBe(30);
    expect(tight.requiredMinutes).toBe(60);
    expect(tight.timeFeasible).toBe(false);
    expect(tight.ok).toBe(false);

    expect(roomy.usableMinutes).toBe(480);
    expect(roomy.requiredMinutes).toBe(60);
    expect(roomy.timeFeasible).toBe(true);
    expect(roomy.ok).toBe(true);

    // The read was scoped to each VA's own row (not a shared constant).
    expect(p.vaProfileFindUnique).toHaveBeenCalledWith({
      where: { vaUserId: "va_tight" },
      select: { timezone: true, workingHours: true },
    });
    expect(p.vaProfileFindUnique).toHaveBeenCalledWith({
      where: { vaUserId: "va_roomy" },
      select: { timezone: true, workingHours: true },
    });
  });
});
