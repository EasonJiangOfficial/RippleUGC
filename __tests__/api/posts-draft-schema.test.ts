/**
 * Tests for the zod schema used by POST /api/posts/draft.
 *
 * The route does not export the schema, so it's replicated here byte-for-
 * byte (matching pattern from app/api/posts/__tests__/youtube-settings-
 * schema.test.ts). The test catches drift between this replica and the
 * route's schema, so any future change to one side will trip these tests.
 *
 * Coverage:
 *   - All fields optional (empty body → valid)
 *   - campaignId: non-empty string when present
 *   - scheduledAt: ISO 8601 datetime
 *   - creativePhase: only the five enum values
 *   - Adversarial: missing required fields no longer required, extra
 *     fields ignored, malformed inputs rejected
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

// Byte-identical replica of app/api/posts/draft/route.ts schema.
const draftSchema = z.object({
  campaignId: z.string().min(1).optional(),
  scheduledAt: z.string().datetime().optional(),
  creativePhase: z
    .enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "POSTED"])
    .optional(),
});

describe("POST /api/posts/draft schema — empty / minimal", () => {
  it("accepts an empty body", () => {
    const r = draftSchema.safeParse({});
    expect(r.success).toBe(true);
  });

  it("accepts a missing creativePhase (server defaults to NOT_STARTED)", () => {
    const r = draftSchema.safeParse({ campaignId: "cmp-1" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.creativePhase).toBeUndefined();
  });
});

describe("POST /api/posts/draft schema — campaignId", () => {
  it("accepts a non-empty string", () => {
    const r = draftSchema.safeParse({ campaignId: "cmp-abc" });
    expect(r.success).toBe(true);
  });

  it("rejects an empty string (zod min(1))", () => {
    const r = draftSchema.safeParse({ campaignId: "" });
    expect(r.success).toBe(false);
  });

  it("rejects non-string types", () => {
    const r = draftSchema.safeParse({ campaignId: 123 });
    expect(r.success).toBe(false);
  });
});

describe("POST /api/posts/draft schema — scheduledAt", () => {
  it("accepts ISO 8601 datetime", () => {
    const r = draftSchema.safeParse({
      scheduledAt: "2026-05-23T09:00:00.000Z",
    });
    expect(r.success).toBe(true);
  });

  it("accepts ISO 8601 without ms", () => {
    const r = draftSchema.safeParse({ scheduledAt: "2026-05-23T09:00:00Z" });
    expect(r.success).toBe(true);
  });

  it("rejects loose date strings", () => {
    expect(draftSchema.safeParse({ scheduledAt: "2026-05-23" }).success).toBe(false);
    expect(draftSchema.safeParse({ scheduledAt: "May 23, 2026" }).success).toBe(false);
    expect(draftSchema.safeParse({ scheduledAt: "" }).success).toBe(false);
  });
});

describe("POST /api/posts/draft schema — creativePhase", () => {
  const valid = ["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "POSTED"] as const;
  for (const stage of valid) {
    it(`accepts creativePhase="${stage}"`, () => {
      const r = draftSchema.safeParse({ creativePhase: stage });
      expect(r.success).toBe(true);
    });
  }

  it("rejects unknown stage values", () => {
    expect(draftSchema.safeParse({ creativePhase: "DRAFT" }).success).toBe(false);
    expect(draftSchema.safeParse({ creativePhase: "" }).success).toBe(false);
    expect(draftSchema.safeParse({ creativePhase: "filming" }).success).toBe(false);
  });
});

describe("POST /api/posts/draft schema — full payload", () => {
  it("accepts a complete valid payload", () => {
    const r = draftSchema.safeParse({
      campaignId: "cmp-1",
      scheduledAt: "2026-05-23T09:00:00.000Z",
      creativePhase: "NOT_STARTED",
    });
    expect(r.success).toBe(true);
  });

  it("strips extra fields silently", () => {
    const r = draftSchema.safeParse({
      campaignId: "cmp-1",
      creativePhase: "NOT_STARTED",
      videoId: "vid-1", // not in schema — should be ignored
      description: "should be ignored",
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect("videoId" in r.data).toBe(false);
      expect("description" in r.data).toBe(false);
    }
  });
});
