/**
 * Unit tests for applyReferenceVideoChange — the pure reducer the
 * planner uses to optimistically reflect a link/unlink in its local
 * posts array. Mirrors the test pattern used for applyOptimisticStatus
 * (production code calls this same function, no parallel impl).
 */
import { describe, it, expect } from "vitest";
import { applyReferenceVideoChange } from "@/lib/planner/reference-video-state";

interface FakePost {
  readonly id: string;
  readonly description: string | null;
  readonly referenceVideoType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  readonly referenceVideoId?: string | null;
  readonly referenceVideoSnapshot?: unknown;
}

const post = (overrides: Partial<FakePost> & { id: string }): FakePost => ({
  description: null,
  ...overrides,
});

describe("applyReferenceVideoChange — attach", () => {
  it("populates all three fields on the matching post", () => {
    const before: FakePost[] = [
      post({ id: "a" }),
      post({ id: "b" }),
    ];
    const out = applyReferenceVideoChange(before, "b", {
      type: "TREND_VIDEO",
      referenceVideoId: "T-1",
      snapshot: {
        title: "hi",
        thumbnailUrl: null,
        videoUrl: null,
        platform: "tiktok",
        createdAt: "2026-05-01T00:00:00.000Z",
      },
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(before[0]); // a passed through by reference
    expect(out[1]).toEqual({
      ...before[1],
      referenceVideoType: "TREND_VIDEO",
      referenceVideoId: "T-1",
      referenceVideoSnapshot: {
        title: "hi",
        thumbnailUrl: null,
        videoUrl: null,
        platform: "tiktok",
        createdAt: "2026-05-01T00:00:00.000Z",
      },
    });
  });
});

describe("applyReferenceVideoChange — detach", () => {
  it("sets all three fields to null on the matching post", () => {
    const before: FakePost[] = [
      post({
        id: "a",
        referenceVideoType: "PUBLIC_CREATOR_VIDEO",
        referenceVideoId: "P-1",
        referenceVideoSnapshot: { createdAt: "2026-05-01T00:00:00.000Z" },
      }),
    ];
    const out = applyReferenceVideoChange(before, "a", {
      type: null,
      referenceVideoId: null,
      snapshot: null,
    });
    expect(out[0]).toMatchObject({
      id: "a",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });
  });
});

describe("applyReferenceVideoChange — identity preservation", () => {
  it("returns the original array reference when the id isn't found", () => {
    const before: FakePost[] = [post({ id: "a" })];
    const out = applyReferenceVideoChange(before, "nope", {
      type: null,
      referenceVideoId: null,
      snapshot: null,
    });
    expect(out).toBe(before);
  });

  it("does not mutate the input post objects", () => {
    const before: FakePost[] = [post({ id: "a" })];
    const frozen = Object.freeze(before[0]);
    const out = applyReferenceVideoChange([frozen], "a", {
      type: "TREND_VIDEO",
      referenceVideoId: "T-1",
      snapshot: null,
    });
    // The original frozen object remains untouched.
    expect(frozen).toEqual({ id: "a", description: null });
    expect(out[0]).not.toBe(frozen);
  });

  it("preserves other rows by reference", () => {
    const a = post({ id: "a" });
    const b = post({ id: "b" });
    const c = post({ id: "c" });
    const out = applyReferenceVideoChange([a, b, c], "b", {
      type: "TREND_VIDEO",
      referenceVideoId: "T-1",
      snapshot: null,
    });
    expect(out[0]).toBe(a);
    expect(out[2]).toBe(c);
    expect(out[1]).not.toBe(b);
  });
});
