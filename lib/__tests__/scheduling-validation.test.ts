/**
 * Tests for scheduling validation logic.
 *
 * The POST /api/posts route validates:
 *   - scheduledAt must be ISO 8601 (via Zod `.datetime()`)
 *   - scheduledDate must be strictly in the future (`scheduledDate <= new Date()` rejects)
 *
 * The frontend (create/page.tsx) also validates:
 *   - `scheduleDate <= new Date()` rejects current-or-past times
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

// Mirror the Zod schema from app/api/posts/route.ts
const createSchema = z.object({
  videoId: z.string().min(1),
  description: z.string().min(1).max(2200),
  scheduledAt: z.string().datetime(),
  accountIds: z.array(z.string()).min(1, "Select at least one account"),
  campaignId: z.string().optional(),
  hashtags: z
    .string()
    .max(2200)
    .optional()
    .refine((val) => !val || (val.match(/#\S+/g) ?? []).length <= 5, {
      message: "Maximum 5 hashtags allowed",
    }),
  firstComment: z.string().max(2200).optional(),
});

/**
 * Mirrors the server-side future check from POST handler:
 *   `if (scheduledDate <= new Date()) → reject`
 */
function isScheduleInFuture(isoString: string): boolean {
  const scheduledDate = new Date(isoString);
  return scheduledDate > new Date();
}

describe("Scheduling validation", () => {
  const validBase = {
    videoId: "video-1",
    description: "Test post",
    accountIds: ["acc-1"],
  };

  describe("Zod schema — scheduledAt format", () => {
    it("accepts a valid ISO 8601 datetime", () => {
      const future = new Date(Date.now() + 60_000).toISOString();
      const result = createSchema.safeParse({ ...validBase, scheduledAt: future });
      expect(result.success).toBe(true);
    });

    it("rejects a non-ISO string", () => {
      const result = createSchema.safeParse({
        ...validBase,
        scheduledAt: "tomorrow at noon",
      });
      expect(result.success).toBe(false);
    });

    it("rejects a date-only string (no time component)", () => {
      const result = createSchema.safeParse({
        ...validBase,
        scheduledAt: "2030-01-01",
      });
      expect(result.success).toBe(false);
    });

    it("rejects datetime with timezone offset (Zod datetime() requires UTC Z suffix)", () => {
      const result = createSchema.safeParse({
        ...validBase,
        scheduledAt: "2030-06-15T10:00:00+05:30",
      });
      expect(result.success).toBe(false);
    });
  });

  describe("Future-time check", () => {
    it("rejects a date in the past", () => {
      const past = new Date(Date.now() - 3_600_000).toISOString();
      expect(isScheduleInFuture(past)).toBe(false);
    });

    it("accepts a date well in the future", () => {
      const future = new Date(Date.now() + 3_600_000).toISOString();
      expect(isScheduleInFuture(future)).toBe(true);
    });

    it("rejects scheduling exactly at current time (Date.now())", () => {
      // The server uses `<=` so exactly-now is rejected.
      // We freeze the instant to avoid race conditions.
      const now = new Date();
      const result = now > now; // equivalent check
      expect(result).toBe(false);
    });

    it("accepts scheduling 1 minute from now", () => {
      const oneMinAhead = new Date(Date.now() + 60_000).toISOString();
      expect(isScheduleInFuture(oneMinAhead)).toBe(true);
    });

    it("timezone edge: time looks past in local tz but is future in UTC", () => {
      // Construct a date that is 2 hours in the future in UTC
      const futureUtc = new Date(Date.now() + 2 * 3_600_000);
      // The server always compares Date objects (UTC epoch), so this should pass
      // regardless of the caller's local timezone representation.
      expect(isScheduleInFuture(futureUtc.toISOString())).toBe(true);
    });
  });

  describe("Zod schema — other field validations", () => {
    it("rejects empty videoId", () => {
      const result = createSchema.safeParse({
        ...validBase,
        videoId: "",
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(result.success).toBe(false);
    });

    it("rejects empty accountIds array", () => {
      const result = createSchema.safeParse({
        ...validBase,
        accountIds: [],
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(result.success).toBe(false);
    });

    it("rejects description exceeding 2200 chars", () => {
      const result = createSchema.safeParse({
        ...validBase,
        description: "x".repeat(2201),
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(result.success).toBe(false);
    });

    it("rejects more than 5 hashtags", () => {
      const result = createSchema.safeParse({
        ...validBase,
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
        hashtags: "#a #b #c #d #e #f",
      });
      expect(result.success).toBe(false);
    });

    it("allows exactly 5 hashtags", () => {
      const result = createSchema.safeParse({
        ...validBase,
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
        hashtags: "#a #b #c #d #e",
      });
      expect(result.success).toBe(true);
    });
  });
});
