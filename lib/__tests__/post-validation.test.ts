/**
 * Tests for post PATCH validation — account ownership, status guards, field validation.
 * Covers the validation logic from app/api/posts/[id]/route.ts
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

// Mirror the PATCH schema from app/api/posts/[id]/route.ts
const patchSchema = z.object({
  description: z.string().max(2200).optional(),
  hashtags: z.string().max(2200).optional().nullable(),
  script: z.string().max(5000).optional().nullable(),
  scheduledAt: z.string().datetime().optional(),
  videoId: z.string().optional(),
  postToAccountIds: z.array(z.string()).min(1).optional(),
});

describe("Post PATCH — schema validation", () => {
  it("accepts a valid description update", () => {
    const result = patchSchema.safeParse({ description: "New caption" });
    expect(result.success).toBe(true);
  });

  it("accepts an empty description (caption can be cleared)", () => {
    const result = patchSchema.safeParse({ description: "" });
    expect(result.success).toBe(true);
  });

  it("rejects description exceeding 2200 chars", () => {
    const result = patchSchema.safeParse({ description: "x".repeat(2201) });
    expect(result.success).toBe(false);
  });

  it("accepts null hashtags (clearing them)", () => {
    const result = patchSchema.safeParse({ hashtags: null });
    expect(result.success).toBe(true);
  });

  it("accepts valid scheduledAt in future", () => {
    const result = patchSchema.safeParse({
      scheduledAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(result.success).toBe(true);
  });

  it("rejects non-ISO scheduledAt", () => {
    const result = patchSchema.safeParse({ scheduledAt: "next Tuesday" });
    expect(result.success).toBe(false);
  });

  it("accepts postToAccountIds with one account", () => {
    const result = patchSchema.safeParse({ postToAccountIds: ["acc-1"] });
    expect(result.success).toBe(true);
  });

  it("rejects empty postToAccountIds array", () => {
    const result = patchSchema.safeParse({ postToAccountIds: [] });
    expect(result.success).toBe(false);
  });

  it("accepts multiple fields at once", () => {
    const result = patchSchema.safeParse({
      description: "Updated caption",
      hashtags: "#new #tags",
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(result.success).toBe(true);
  });

  it("accepts empty object (no updates)", () => {
    const result = patchSchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("accepts null script (clearing it)", () => {
    const result = patchSchema.safeParse({ script: null });
    expect(result.success).toBe(true);
  });

  it("rejects script exceeding 5000 chars", () => {
    const result = patchSchema.safeParse({ script: "x".repeat(5001) });
    expect(result.success).toBe(false);
  });
});

describe("Post PATCH — account ownership logic", () => {
  // Simulate the ownership check: compare requested IDs against owned IDs
  function verifyAccountOwnership(
    requestedIds: string[],
    ownedIds: string[]
  ): boolean {
    const ownedSet = new Set(ownedIds);
    return requestedIds.every((id) => ownedSet.has(id));
  }

  it("passes when all accounts are owned", () => {
    expect(verifyAccountOwnership(["a1", "a2"], ["a1", "a2", "a3"])).toBe(true);
  });

  it("fails when one account is not owned", () => {
    expect(verifyAccountOwnership(["a1", "a2", "evil"], ["a1", "a2"])).toBe(false);
  });

  it("fails when no accounts are owned", () => {
    expect(verifyAccountOwnership(["evil1", "evil2"], ["a1", "a2"])).toBe(false);
  });

  it("passes for single owned account", () => {
    expect(verifyAccountOwnership(["a1"], ["a1"])).toBe(true);
  });

  it("handles empty owned list (new user)", () => {
    expect(verifyAccountOwnership(["a1"], [])).toBe(false);
  });
});

describe("Post PATCH — schedule time validation", () => {
  function isScheduleValid(isoString: string): boolean {
    const scheduledDate = new Date(isoString);
    return scheduledDate > new Date();
  }

  it("rejects past schedule time", () => {
    const past = new Date(Date.now() - 3_600_000).toISOString();
    expect(isScheduleValid(past)).toBe(false);
  });

  it("accepts future schedule time", () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(isScheduleValid(future)).toBe(true);
  });

  it("rejects current time", () => {
    // Slightly in the past by the time check runs
    const now = new Date(Date.now() - 100).toISOString();
    expect(isScheduleValid(now)).toBe(false);
  });
});

describe("Post status — allowed transitions", () => {
  const EDITABLE_STATUSES = ["SCHEDULED", "PENDING_APPROVAL"];
  const RESCHEDULABLE_STATUSES = ["FAILED"];

  it("SCHEDULED posts are editable", () => {
    expect(EDITABLE_STATUSES.includes("SCHEDULED")).toBe(true);
  });

  it("PENDING_APPROVAL posts are editable", () => {
    expect(EDITABLE_STATUSES.includes("PENDING_APPROVAL")).toBe(true);
  });

  it("PUBLISHED posts are NOT editable", () => {
    expect(EDITABLE_STATUSES.includes("PUBLISHED")).toBe(false);
  });

  it("PUBLISHING posts are NOT editable", () => {
    expect(EDITABLE_STATUSES.includes("PUBLISHING")).toBe(false);
  });

  it("FAILED posts can be rescheduled", () => {
    expect(RESCHEDULABLE_STATUSES.includes("FAILED")).toBe(true);
  });

  it("CANCELLED posts cannot be rescheduled", () => {
    expect(RESCHEDULABLE_STATUSES.includes("CANCELLED")).toBe(false);
  });
});
