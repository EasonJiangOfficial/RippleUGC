/**
 * Unit tests for applyReferenceVideoChange — the pure reducer the
 * planner uses to optimistically reflect a link/unlink in its local
 * posts array. Mirrors the test pattern used for applyOptimisticStatus
 * (production code calls this same function, no parallel impl).
 */
import { describe, it, expect } from "vitest";
import {
  applyReferenceVideoChange,
  mergeReferenceVideoWithPending,
} from "@/lib/planner/reference-video-state";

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

// ─── mergeReferenceVideoWithPending (codex-review-pass-2-2) ────────────────
//
// Same race-protection pattern as the status picker's mergeWithPending:
// when a post id is in the pending Set, its reference-video fields stay
// LOCAL across a polling refresh so a stale poll can't bounce the chip
// back to the pre-mutation state.

describe("mergeReferenceVideoWithPending", () => {
  it("returns a copy of incoming when the pending set is empty", () => {
    const incoming: FakePost[] = [post({ id: "a" }), post({ id: "b" })];
    const local: FakePost[] = [post({ id: "a" })];
    const out = mergeReferenceVideoWithPending(incoming, local, new Set());
    expect(out).toEqual(incoming);
    // Should be a new array (not the same reference).
    expect(out).not.toBe(incoming);
  });

  it("preserves the local reference-video fields for pending rows", () => {
    // Server still returns the row as linked.
    const incoming: FakePost[] = [
      post({
        id: "a",
        referenceVideoType: "TREND_VIDEO",
        referenceVideoId: "T-1",
        referenceVideoSnapshot: { title: "server" },
      }),
    ];
    // Local has the optimistically-unlinked version.
    const local: FakePost[] = [
      post({
        id: "a",
        referenceVideoType: null,
        referenceVideoId: null,
        referenceVideoSnapshot: null,
      }),
    ];
    const out = mergeReferenceVideoWithPending(
      incoming,
      local,
      new Set(["a"]),
    );
    // Reference fields come from LOCAL.
    expect(out[0].referenceVideoType).toBeNull();
    expect(out[0].referenceVideoId).toBeNull();
    expect(out[0].referenceVideoSnapshot).toBeNull();
    // Other fields come from incoming (status, description, etc.).
    expect(out[0].description).toBe(incoming[0].description);
  });

  it("does not touch rows that aren't in the pending set", () => {
    const incoming: FakePost[] = [
      post({
        id: "a",
        referenceVideoType: "TREND_VIDEO",
        referenceVideoId: "T-1",
        referenceVideoSnapshot: { title: "server" },
      }),
      post({
        id: "b",
        referenceVideoType: "PUBLIC_CREATOR_VIDEO",
        referenceVideoId: "P-1",
      }),
    ];
    const local: FakePost[] = [
      post({ id: "a", referenceVideoType: null }),
      post({ id: "b", referenceVideoType: null }),
    ];
    // Only 'a' is pending.
    const out = mergeReferenceVideoWithPending(
      incoming,
      local,
      new Set(["a"]),
    );
    expect(out[0].referenceVideoType).toBeNull();
    expect(out[1].referenceVideoType).toBe("PUBLIC_CREATOR_VIDEO");
  });

  it("falls back to incoming when a pending id isn't in the local list", () => {
    // Defensive — shouldn't happen in practice (mutation can't be pending
    // for a post that doesn't exist locally) but the function must not
    // crash if it does.
    const incoming: FakePost[] = [
      post({ id: "a", referenceVideoType: "TREND_VIDEO" }),
    ];
    const out = mergeReferenceVideoWithPending(
      incoming,
      [],
      new Set(["a"]),
    );
    expect(out[0].referenceVideoType).toBe("TREND_VIDEO");
  });
});

// ─── safeExternalHref (codex-review-pass-2-1) ──────────────────────────────

describe("safeExternalHref", () => {
  // Import inline to avoid widening the top-level imports above.
  it("returns http(s) URLs unchanged and rejects everything else", async () => {
    const { safeExternalHref } = await import("@/lib/planner/reference-video");
    expect(safeExternalHref("https://example.com/x")).toBe(
      "https://example.com/x",
    );
    expect(safeExternalHref("http://example.com")).toBe("http://example.com");
    expect(safeExternalHref(null)).toBeNull();
    expect(safeExternalHref("")).toBeNull();
    expect(safeExternalHref("javascript:alert(1)")).toBeNull();
    expect(safeExternalHref("data:text/html,<script>1</script>")).toBeNull();
    expect(safeExternalHref("file:///etc/passwd")).toBeNull();
    expect(safeExternalHref("not a url at all")).toBeNull();
  });
});
