/**
 * Tests for the pure draft-row helpers used by the planner's Notion-style
 * "+ Add" optimistic-insert flow.
 *
 * No React, no network — exercises buildOptimisticDraft +
 * reconcileOptimisticDraft + rollbackOptimisticDraft + makeTempDraftId /
 * isOptimisticDraft as plain functions. Production (PostPlannerTable) and
 * these tests call the SAME functions; nothing is duplicated.
 */
import { describe, it, expect } from "vitest";
import {
  buildOptimisticDraft,
  makeTempDraftId,
  isOptimisticDraft,
  reconcileOptimisticDraft,
  rollbackOptimisticDraft,
  type OptimisticPost,
} from "@/lib/planner/draft-row";

function realPost(id: string, overrides: Partial<OptimisticPost> = {}): OptimisticPost {
  return {
    id,
    status: "SCHEDULED",
    description: null,
    scheduledAt: "2026-05-23T09:00:00.000Z",
    campaignId: null,
    video: null,
    targets: [],
    ...overrides,
  };
}

describe("makeTempDraftId / isOptimisticDraft", () => {
  it("mints a string prefixed with 'temp:'", () => {
    const id = makeTempDraftId();
    expect(id.startsWith("temp:")).toBe(true);
    expect(isOptimisticDraft(id)).toBe(true);
  });

  it("returns false for canonical server ids", () => {
    expect(isOptimisticDraft("cmp_2bc4")).toBe(false);
    expect(isOptimisticDraft("cuid_abc123")).toBe(false);
  });

  it("two calls produce different ids", () => {
    const a = makeTempDraftId();
    const b = makeTempDraftId();
    expect(a).not.toBe(b);
  });
});

describe("buildOptimisticDraft", () => {
  it("returns a placeholder shaped like an ApiPost", () => {
    const draft = buildOptimisticDraft({
      tempId: "temp:abc",
      campaignId: "cmp-1",
      scheduledAtIso: "2026-05-23T09:00:00.000Z",
    });
    expect(draft).toMatchObject({
      id: "temp:abc",
      status: "SCHEDULED",
      creativePhase: "NOT_STARTED",
      description: "",
      scheduledAt: "2026-05-23T09:00:00.000Z",
      campaignId: "cmp-1",
      video: null,
      targets: [],
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    });
  });

  it("treats empty campaignId as null (unbound draft)", () => {
    const draft = buildOptimisticDraft({
      tempId: "temp:x",
      campaignId: "",
      scheduledAtIso: "2026-05-23T09:00:00.000Z",
    });
    expect(draft.campaignId).toBe(null);
  });
});

describe("reconcileOptimisticDraft", () => {
  const placeholder = buildOptimisticDraft({
    tempId: "temp:abc",
    campaignId: "cmp-1",
    scheduledAtIso: "2026-05-23T09:00:00.000Z",
  });

  it("swaps the placeholder with the canonical row in place", () => {
    const posts = [realPost("a"), placeholder, realPost("c")];
    const real = realPost("real-id", { campaignId: "cmp-1" });
    const next = reconcileOptimisticDraft(posts, "temp:abc", real);
    expect(next).not.toBe(posts); // new array
    expect(next.map((p) => p.id)).toEqual(["a", "real-id", "c"]);
  });

  it("appends the real post when the placeholder is missing", () => {
    const posts = [realPost("a"), realPost("b")];
    const real = realPost("real-id");
    const next = reconcileOptimisticDraft(posts, "temp:gone", real);
    expect(next.map((p) => p.id)).toEqual(["a", "b", "real-id"]);
  });

  it("returns a slice (no duplicate) when the real post is already present", () => {
    const real = realPost("real-id");
    const posts = [realPost("a"), real];
    const next = reconcileOptimisticDraft(posts, "temp:gone", real);
    expect(next.map((p) => p.id)).toEqual(["a", "real-id"]);
    expect(next).not.toBe(posts); // still immutable
  });

  it("drops the placeholder when a poll already holds the real row (both present)", () => {
    // The poll landed after the server committed the draft and before the
    // POST answered: fetchData kept the polled real row AND re-attached the
    // in-flight placeholder. Swapping would list the real id twice.
    const polled = realPost("real-id", { description: "polled" });
    const posts = [realPost("a"), polled, placeholder];
    const real = realPost("real-id", { description: "from-post" });
    const next = reconcileOptimisticDraft(posts, "temp:abc", real);
    expect(next.map((p) => p.id)).toEqual(["a", "real-id"]);
    expect(next[1]).toBe(real);
  });
});

describe("rollbackOptimisticDraft", () => {
  const placeholder = buildOptimisticDraft({
    tempId: "temp:abc",
    campaignId: "cmp-1",
    scheduledAtIso: "2026-05-23T09:00:00.000Z",
  });

  it("removes the placeholder from the posts array", () => {
    const posts = [realPost("a"), placeholder, realPost("c")];
    const next = rollbackOptimisticDraft(posts, "temp:abc");
    expect(next.map((p) => p.id)).toEqual(["a", "c"]);
    expect(next).not.toBe(posts);
  });

  it("returns a slice when the placeholder is already gone", () => {
    const posts = [realPost("a"), realPost("b")];
    const next = rollbackOptimisticDraft(posts, "temp:gone");
    expect(next.map((p) => p.id)).toEqual(["a", "b"]);
    expect(next).not.toBe(posts);
  });

  it("does not mutate the input array", () => {
    const posts = [realPost("a"), placeholder, realPost("c")];
    const before = posts.map((p) => p.id);
    rollbackOptimisticDraft(posts, "temp:abc");
    expect(posts.map((p) => p.id)).toEqual(before);
  });
});

describe("draft flow end-to-end (pure helpers)", () => {
  it("optimistic-insert → reconcile → row order preserved", () => {
    const tempId = makeTempDraftId();
    const placeholder = buildOptimisticDraft({
      tempId,
      campaignId: "cmp-1",
      scheduledAtIso: "2026-05-23T09:00:00.000Z",
    });
    let posts: OptimisticPost[] = [realPost("a"), realPost("b")];
    posts = [...posts, placeholder];
    expect(posts.map((p) => p.id)).toEqual(["a", "b", tempId]);

    const real = realPost("server-id", { campaignId: "cmp-1" });
    posts = reconcileOptimisticDraft(posts, tempId, real);
    expect(posts.map((p) => p.id)).toEqual(["a", "b", "server-id"]);
  });

  it("optimistic-insert → rollback → state restored", () => {
    const tempId = makeTempDraftId();
    const placeholder = buildOptimisticDraft({
      tempId,
      campaignId: "cmp-1",
      scheduledAtIso: "2026-05-23T09:00:00.000Z",
    });
    let posts: OptimisticPost[] = [realPost("a"), realPost("b")];
    posts = [...posts, placeholder];
    posts = rollbackOptimisticDraft(posts, tempId);
    expect(posts.map((p) => p.id)).toEqual(["a", "b"]);
  });
});


describe("draft-row debounce coordination", () => {
  it("placeholder description is empty so PostPlannerTable renders '(untitled)'", () => {
    // PostPlannerTable's firstLine() returns "(untitled)" for null OR empty
    // strings, so an empty description is the trigger that creates the
    // Notion-style placeholder copy until the user fills it in.
    const draft = buildOptimisticDraft({
      tempId: "temp:abc",
      campaignId: "",
      scheduledAtIso: "2026-05-23T09:00:00.000Z",
    });
    expect(draft.description).toBe("");
  });

  it("two adjacent temp ids never collide", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const id = makeTempDraftId();
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    expect(seen.size).toBe(50);
  });

  it("reconcileOptimisticDraft never duplicates the real id", () => {
    // Simulates the race where the polling refresh swept in the real row
    // BEFORE the optimistic POST returned. We must not end up with two
    // copies (one from the poll, one appended by reconcile).
    const real: OptimisticPost = realPost("real-id");
    const posts = [realPost("a"), real];
    const next = reconcileOptimisticDraft(posts, "temp:gone", real);
    const ids = next.map((p) => p.id);
    expect(ids.filter((id) => id === "real-id").length).toBe(1);
  });
});
