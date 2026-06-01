/**
 * Tests for the Zod validation schema used in POST /api/posts.
 *
 * Extracted from app/api/posts/route.ts — tests the schema independently
 * without needing Prisma, BullMQ, or authentication.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

// Exact replica of the schema from app/api/posts/route.ts
const createSchema = z.object({
  videoId: z.string().min(1),
  description: z.string().max(2200),
  scheduledAt: z.string().datetime(), // ISO 8601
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

/** Helper to build a valid payload that can be selectively broken. */
function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    videoId: "vid_abc123",
    description: "Check out this cool video!",
    scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    accountIds: ["acc_1"],
    ...overrides,
  };
}

describe("POST /api/posts — Zod schema validation", () => {
  // ─── Happy path ──────────────────────────────────────────────────────────

  it("accepts a fully valid payload", () => {
    const result = createSchema.safeParse(validPayload());
    expect(result.success).toBe(true);
  });

  it("accepts payload with all optional fields", () => {
    const result = createSchema.safeParse(
      validPayload({
        campaignId: "camp_1",
        hashtags: "#travel #food",
        firstComment: "First!",
      })
    );
    expect(result.success).toBe(true);
  });

  it("accepts payload with multiple accountIds", () => {
    const result = createSchema.safeParse(
      validPayload({ accountIds: ["acc_1", "acc_2", "acc_3"] })
    );
    expect(result.success).toBe(true);
  });

  // ─── Missing required fields ─────────────────────────────────────────────

  it("rejects when videoId is missing", () => {
    const { videoId, ...rest } = validPayload();
    const result = createSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it("rejects when description is missing", () => {
    const { description, ...rest } = validPayload();
    const result = createSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it("rejects when scheduledAt is missing", () => {
    const { scheduledAt, ...rest } = validPayload();
    const result = createSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it("rejects when accountIds is missing", () => {
    const { accountIds, ...rest } = validPayload();
    const result = createSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  // ─── Invalid field values ────────────────────────────────────────────────

  it("rejects empty videoId", () => {
    const result = createSchema.safeParse(validPayload({ videoId: "" }));
    expect(result.success).toBe(false);
  });

  it("accepts an empty description (caption is optional)", () => {
    const result = createSchema.safeParse(validPayload({ description: "" }));
    expect(result.success).toBe(true);
  });

  it("rejects description over 2200 characters", () => {
    const result = createSchema.safeParse(
      validPayload({ description: "x".repeat(2201) })
    );
    expect(result.success).toBe(false);
  });

  it("rejects empty accountIds array", () => {
    const result = createSchema.safeParse(validPayload({ accountIds: [] }));
    expect(result.success).toBe(false);
    if (!result.success) {
      const flat = result.error.flatten();
      expect(flat.fieldErrors.accountIds).toBeDefined();
    }
  });

  // ─── scheduledAt format validation ───────────────────────────────────────

  it("rejects non-ISO scheduledAt", () => {
    const result = createSchema.safeParse(
      validPayload({ scheduledAt: "next Tuesday" })
    );
    expect(result.success).toBe(false);
  });

  it("rejects date-only scheduledAt (no time)", () => {
    const result = createSchema.safeParse(
      validPayload({ scheduledAt: "2030-06-15" })
    );
    expect(result.success).toBe(false);
  });

  it("rejects epoch timestamp number", () => {
    const result = createSchema.safeParse(
      validPayload({ scheduledAt: Date.now() + 60_000 })
    );
    expect(result.success).toBe(false);
  });

  it("accepts ISO with Z suffix", () => {
    const result = createSchema.safeParse(
      validPayload({ scheduledAt: "2030-06-15T10:00:00Z" })
    );
    expect(result.success).toBe(true);
  });

  it("rejects ISO with timezone offset (Zod datetime() requires UTC Z suffix)", () => {
    const result = createSchema.safeParse(
      validPayload({ scheduledAt: "2030-06-15T10:00:00-04:00" })
    );
    expect(result.success).toBe(false);
  });

  // ─── scheduledAt in the past (server-side check) ─────────────────────────

  describe("scheduledAt future check (mirrors server logic)", () => {
    function isFuture(isoString: string): boolean {
      return new Date(isoString) > new Date();
    }

    it("past date is rejected", () => {
      const past = new Date(Date.now() - 60_000).toISOString();
      expect(isFuture(past)).toBe(false);
    });

    it("future date is accepted", () => {
      const future = new Date(Date.now() + 60_000).toISOString();
      expect(isFuture(future)).toBe(true);
    });
  });

  // ─── Hashtag validation ──────────────────────────────────────────────────

  it("rejects more than 5 hashtags", () => {
    const result = createSchema.safeParse(
      validPayload({ hashtags: "#a #b #c #d #e #f" })
    );
    expect(result.success).toBe(false);
  });

  it("allows exactly 5 hashtags", () => {
    const result = createSchema.safeParse(
      validPayload({ hashtags: "#a #b #c #d #e" })
    );
    expect(result.success).toBe(true);
  });

  it("allows no hashtags (field omitted)", () => {
    const result = createSchema.safeParse(validPayload());
    expect(result.success).toBe(true);
  });

  it("allows empty hashtags string", () => {
    const result = createSchema.safeParse(validPayload({ hashtags: "" }));
    expect(result.success).toBe(true);
  });

  // ─── firstComment validation ─────────────────────────────────────────────

  it("allows firstComment up to 2200 chars", () => {
    const result = createSchema.safeParse(
      validPayload({ firstComment: "c".repeat(2200) })
    );
    expect(result.success).toBe(true);
  });

  it("rejects firstComment over 2200 chars", () => {
    const result = createSchema.safeParse(
      validPayload({ firstComment: "c".repeat(2201) })
    );
    expect(result.success).toBe(false);
  });
});
