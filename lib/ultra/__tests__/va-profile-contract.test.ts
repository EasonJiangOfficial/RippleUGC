/**
 * lib/ultra/__tests__/va-profile-contract.test.ts
 *
 * The admin VaProfile payload contract is the throw-safe boundary: whatever it
 * accepts MUST round-trip through `buildShiftProfile` (the dispatch parser)
 * without throwing, and whatever the parser would reject the admin zod must
 * reject FIRST (with a human error). These tests pin both directions plus the
 * hard constraints the dispatch parser deliberately does NOT enforce
 * (per-break bounds/order/overlap) which the admin schema must.
 */
import { describe, it, expect } from "vitest";

// buildShiftProfile lives in schedule-context, which imports prisma — mock it so
// importing the module has no side effects (buildShiftProfile never calls it).
import { vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { buildShiftProfile } from "@/lib/ultra/schedule-context";
import {
  vaProfilePayloadSchema,
  adminWorkingHoursSchema,
  toWorkingHoursJson,
  isValidIanaTimezone,
  minutesToHhmm,
} from "@/lib/ultra/va-profile-contract";

function accepts(workingHours: unknown, timezone = "America/Los_Angeles") {
  return vaProfilePayloadSchema.safeParse({
    vaUserId: "va_1",
    timezone,
    workingHours,
  });
}

describe("vaProfilePayloadSchema — accepts valid + round-trips through the parser", () => {
  it("accepts a full valid object and buildShiftProfile does NOT throw", () => {
    const wh = {
      start: "12:00",
      end: "20:00",
      breaks: [{ start: "15:00", end: "15:30" }],
      prePostScrollMin: 12,
      postPostScrollMin: 6,
    };
    const parsed = accepts(wh);
    expect(parsed.success).toBe(true);
    const json = toWorkingHoursJson(parsed.success ? parsed.data.workingHours : null);
    const profile = buildShiftProfile({ timezone: "America/Los_Angeles", workingHours: json });
    expect(profile.shiftStartMin).toBe(720);
    expect(profile.shiftEndMin).toBe(1200);
    expect(profile.breaks).toEqual([{ startMin: 900, endMin: 930 }]);
    expect(profile.warmupPreMin).toBe(12);
    expect(profile.warmupPostMin).toBe(6);
  });

  it("accepts workingHours: null (the only legal fallback) → default hours", () => {
    const parsed = accepts(null);
    expect(parsed.success).toBe(true);
    expect(toWorkingHoursJson(null)).toBeNull();
    const profile = buildShiftProfile({ timezone: "UTC", workingHours: null });
    expect(profile.shiftStartMin).toBe(540); // 09:00
    expect(profile.shiftEndMin).toBe(1020); // 17:00
  });

  it("defaults breaks to [] when omitted and omits undefined scroll overrides", () => {
    const parsed = accepts({ start: "09:00", end: "17:00" });
    expect(parsed.success).toBe(true);
    const json = toWorkingHoursJson(parsed.success ? parsed.data.workingHours : null);
    expect(json).toEqual({ start: "09:00", end: "17:00", breaks: [] });
    // no prePostScrollMin / postPostScrollMin keys at all
    expect(json && "prePostScrollMin" in json).toBe(false);
  });
});

describe("vaProfilePayloadSchema — rejects everything the parser would choke on", () => {
  it("rejects a bad HH:MM (25:00)", () => {
    expect(accepts({ start: "25:00", end: "17:00" }).success).toBe(false);
  });

  it("rejects start >= end", () => {
    expect(accepts({ start: "17:00", end: "17:00" }).success).toBe(false);
    expect(accepts({ start: "18:00", end: "09:00" }).success).toBe(false);
  });

  it("rejects a break OUTSIDE the shift (parser would silently clamp it)", () => {
    const r = accepts({ start: "12:00", end: "20:00", breaks: [{ start: "08:00", end: "09:00" }] });
    expect(r.success).toBe(false);
  });

  it("rejects a break whose start >= end", () => {
    const r = accepts({ start: "09:00", end: "17:00", breaks: [{ start: "12:30", end: "12:00" }] });
    expect(r.success).toBe(false);
  });

  it("rejects OVERLAPPING breaks", () => {
    const r = accepts({
      start: "09:00",
      end: "18:00",
      breaks: [
        { start: "12:00", end: "13:00" },
        { start: "12:30", end: "13:30" },
      ],
    });
    expect(r.success).toBe(false);
  });

  it("rejects a non-positive / non-int scroll override (0, negative, float)", () => {
    expect(accepts({ start: "09:00", end: "17:00", prePostScrollMin: 0 }).success).toBe(false);
    expect(accepts({ start: "09:00", end: "17:00", prePostScrollMin: -5 }).success).toBe(false);
    expect(accepts({ start: "09:00", end: "17:00", postPostScrollMin: 5.5 }).success).toBe(false);
  });

  it("rejects an invalid IANA timezone but accepts a real one", () => {
    expect(accepts({ start: "09:00", end: "17:00" }, "Mars/Phobos").success).toBe(false);
    expect(accepts({ start: "09:00", end: "17:00" }, "Asia/Manila").success).toBe(true);
  });
});

describe("isValidIanaTimezone + minutesToHhmm", () => {
  it("validates known zones and rejects junk", () => {
    expect(isValidIanaTimezone("America/New_York")).toBe(true);
    expect(isValidIanaTimezone("UTC")).toBe(true);
    expect(isValidIanaTimezone("")).toBe(false);
    expect(isValidIanaTimezone("Not/AZone")).toBe(false);
  });

  it("formats minutes to zero-padded HH:MM", () => {
    expect(minutesToHhmm(0)).toBe("00:00");
    expect(minutesToHhmm(540)).toBe("09:00");
    expect(minutesToHhmm(1200)).toBe("20:00");
    expect(minutesToHhmm(935)).toBe("15:35");
  });
});

describe("adminWorkingHoursSchema is a strict superset of the parser shape", () => {
  it("a value the admin schema accepts never makes buildShiftProfile throw", () => {
    const samples = [
      { start: "00:00", end: "23:59" },
      { start: "06:00", end: "14:00", breaks: [{ start: "10:00", end: "10:15" }] },
      { start: "12:00", end: "20:00", prePostScrollMin: 1, postPostScrollMin: 1 },
    ];
    for (const s of samples) {
      const parsed = adminWorkingHoursSchema.safeParse(s);
      expect(parsed.success).toBe(true);
      const json = toWorkingHoursJson(parsed.success ? parsed.data : null);
      expect(() =>
        buildShiftProfile({ timezone: "UTC", workingHours: json }),
      ).not.toThrow();
    }
  });
});
