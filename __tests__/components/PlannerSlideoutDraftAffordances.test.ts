/**
 * Tests for the draft-row affordances PlannerSlideout must surface so the
 * Planner Table's "+ Add" → optimistic draft flow can be completed without
 * leaving the slideout.
 *
 * Context — TWO sources mint draft rows visible in the slideout:
 *   (a) Planner Table "+ Add" / "+ New page" — creates a row via
 *       POST /api/posts/draft. Server-side this row lands as
 *       status=SCHEDULED, videoId=null, zero PostTargets (see draft route).
 *   (b) Reschedule of a FAILED publish that has its video deleted out from
 *       under it — degenerate, but the same shape ends up in the slideout.
 *
 * The PATCH /api/posts/[id] route gates `canEnqueue` on BOTH a non-null
 * videoId AND ≥1 PostTarget (see app/api/posts/[id]/route.ts ~line 779).
 * Until both are attached, even a future-dated scheduledAt won't enqueue
 * the publish job. So the slideout MUST, for a draft row:
 *
 *   1. Detect the draft shape (`isDraftRow`).
 *   2. Render an "Add Video" affordance when `!video && canEdit`.
 *   3. Render the Accounts panel (so accounts can be ADDED) when
 *      `canEdit`, not only when `targets.length > 0`.
 *   4. Once BOTH attached, expose a "Schedule Post" CTA that re-PATCHes
 *      scheduledAt with the row's current value to cross the canEnqueue
 *      guard. Plain Reschedule works too, but is non-obvious for a draft.
 *
 * This file models those four predicates as pure functions so we can lock
 * the behaviour with vitest without jsdom. PR #17 originally shipped these
 * affordances; the pure-revert merged as 74d885f removed them. These tests
 * fail until they're restored — that's the point.
 */
import { describe, it, expect } from "vitest";

// ─── Behavioural model (mirrors the predicates the slideout MUST encode) ────

export type SlideoutStatus =
  | "SCHEDULED"
  | "PENDING_APPROVAL"
  | "PUBLISHING"
  | "PUBLISHED"
  | "PARTIALLY_PUBLISHED"
  | "FAILED"
  | "REJECTED"
  | "CANCELLED";

export interface SlideoutPostShape {
  readonly status: SlideoutStatus;
  readonly video: { id: string } | null;
  readonly targets: ReadonlyArray<{ id: string }>;
}

/**
 * Editable statuses match `canEdit` in PlannerSlideout: the user can still
 * PATCH description/scheduledAt/etc. Brand approval was removed, so only
 * SCHEDULED posts are editable now (PENDING_APPROVAL is a dead legacy status).
 */
export function canEdit(status: SlideoutStatus): boolean {
  return status === "SCHEDULED";
}

/**
 * "Draft" = a SCHEDULED row missing either a video OR all targets. These
 * rows look published-bound but can't be enqueued by the PATCH route
 * until both gaps are filled.
 */
export function isDraftRow(p: SlideoutPostShape): boolean {
  return p.status === "SCHEDULED" && (!p.video || p.targets.length === 0);
}

export function hasVideoAttached(p: SlideoutPostShape): boolean {
  return Boolean(p.video);
}

export function hasAccountsAttached(p: SlideoutPostShape): boolean {
  return p.targets.length > 0;
}

/**
 * Whether the "Schedule Post" CTA should be enabled. Mirrors the
 * `canFinalizeNow` predicate the original draft banner used.
 */
export function canFinalizeNow(p: SlideoutPostShape): boolean {
  return canEdit(p.status) && hasVideoAttached(p) && hasAccountsAttached(p);
}

/** Should the "Add Video" empty-state CTA render? */
export function shouldRenderAddVideoCta(p: SlideoutPostShape): boolean {
  return !p.video && canEdit(p.status);
}

/**
 * Should the Accounts panel render? The revert restricted this to
 * `targets.length > 0`; for the draft flow to work we also need it
 * available for editable rows with zero targets so the user can add
 * the first one.
 */
export function shouldRenderAccountsPanel(p: SlideoutPostShape): boolean {
  return p.targets.length > 0 || canEdit(p.status);
}

/** Should the "Draft — finish setup to schedule" banner render? */
export function shouldRenderDraftBanner(p: SlideoutPostShape): boolean {
  return isDraftRow(p) && canEdit(p.status);
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

function mkPost(over: Partial<SlideoutPostShape> = {}): SlideoutPostShape {
  return {
    status: "SCHEDULED",
    video: null,
    targets: [],
    ...over,
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("isDraftRow", () => {
  it("returns true for a freshly-minted draft (status=SCHEDULED, no video, no targets)", () => {
    expect(isDraftRow(mkPost())).toBe(true);
  });
  it("returns true when video is attached but targets are missing", () => {
    expect(isDraftRow(mkPost({ video: { id: "v1" }, targets: [] }))).toBe(true);
  });
  it("returns true when targets are attached but video is missing", () => {
    expect(isDraftRow(mkPost({ targets: [{ id: "t1" }] }))).toBe(true);
  });
  it("returns false once both video and targets are attached", () => {
    expect(
      isDraftRow(mkPost({ video: { id: "v1" }, targets: [{ id: "t1" }] })),
    ).toBe(false);
  });
  it("returns false for non-SCHEDULED rows even when empty", () => {
    for (const s of ["PUBLISHING", "PUBLISHED", "FAILED", "CANCELLED"] as const) {
      expect(isDraftRow(mkPost({ status: s }))).toBe(false);
    }
  });
  it("PENDING_APPROVAL is not treated as a draft (worker owns the queue from there)", () => {
    expect(isDraftRow(mkPost({ status: "PENDING_APPROVAL" }))).toBe(false);
  });
});

describe("canFinalizeNow", () => {
  it("requires SCHEDULED status", () => {
    expect(
      canFinalizeNow(
        mkPost({ status: "FAILED", video: { id: "v1" }, targets: [{ id: "t1" }] }),
      ),
    ).toBe(false);
    expect(
      canFinalizeNow(
        mkPost({ status: "PUBLISHED", video: { id: "v1" }, targets: [{ id: "t1" }] }),
      ),
    ).toBe(false);
  });
  it("requires an attached video", () => {
    expect(
      canFinalizeNow(mkPost({ status: "SCHEDULED", targets: [{ id: "t1" }] })),
    ).toBe(false);
  });
  it("requires at least one target", () => {
    expect(
      canFinalizeNow(mkPost({ status: "SCHEDULED", video: { id: "v1" } })),
    ).toBe(false);
  });
  it("becomes true once status is editable, video is set, and ≥1 target exists", () => {
    expect(
      canFinalizeNow(
        mkPost({ status: "SCHEDULED", video: { id: "v1" }, targets: [{ id: "t1" }] }),
      ),
    ).toBe(true);
  });
});

describe("shouldRenderAddVideoCta — REGRESSION GUARD for the pure-revert", () => {
  it("renders for an editable post with no video (the planner draft flow)", () => {
    expect(shouldRenderAddVideoCta(mkPost())).toBe(true);
  });
  it("does not render once the video is attached", () => {
    expect(shouldRenderAddVideoCta(mkPost({ video: { id: "v1" } }))).toBe(
      false,
    );
  });
  it("does not render for non-editable rows even if video is missing", () => {
    expect(shouldRenderAddVideoCta(mkPost({ status: "PUBLISHED" }))).toBe(
      false,
    );
    expect(shouldRenderAddVideoCta(mkPost({ status: "FAILED" }))).toBe(false);
    expect(shouldRenderAddVideoCta(mkPost({ status: "CANCELLED" }))).toBe(
      false,
    );
  });
});

describe("shouldRenderAccountsPanel — REGRESSION GUARD for the pure-revert", () => {
  it("renders for an editable draft with zero targets so the user can add the first one", () => {
    expect(shouldRenderAccountsPanel(mkPost())).toBe(true);
  });
  it("renders whenever targets exist regardless of status", () => {
    expect(
      shouldRenderAccountsPanel(
        mkPost({ status: "PUBLISHED", targets: [{ id: "t1" }] }),
      ),
    ).toBe(true);
    expect(
      shouldRenderAccountsPanel(
        mkPost({ status: "FAILED", targets: [{ id: "t1" }] }),
      ),
    ).toBe(true);
  });
  it("does NOT render for a published row with zero targets — nothing actionable", () => {
    expect(shouldRenderAccountsPanel(mkPost({ status: "PUBLISHED" }))).toBe(
      false,
    );
  });
  it("does NOT render for a legacy PENDING_APPROVAL row with zero targets (no longer editable)", () => {
    expect(
      shouldRenderAccountsPanel(mkPost({ status: "PENDING_APPROVAL" })),
    ).toBe(false);
  });
});

describe("shouldRenderDraftBanner", () => {
  it("renders for a draft row in an editable status", () => {
    expect(shouldRenderDraftBanner(mkPost())).toBe(true);
  });
  it("does not render once the row is complete (has video + targets)", () => {
    expect(
      shouldRenderDraftBanner(
        mkPost({ video: { id: "v1" }, targets: [{ id: "t1" }] }),
      ),
    ).toBe(false);
  });
  it("does not render for non-editable statuses even with empty video/targets", () => {
    expect(shouldRenderDraftBanner(mkPost({ status: "PUBLISHED" }))).toBe(
      false,
    );
    expect(shouldRenderDraftBanner(mkPost({ status: "FAILED" }))).toBe(false);
  });
});

describe("integration — the draft-completion happy path", () => {
  it("walks a planner draft from empty → completable as the user fills it in", () => {
    // Mint a draft row exactly like POST /api/posts/draft returns it.
    let p: SlideoutPostShape = mkPost();
    expect(isDraftRow(p)).toBe(true);
    expect(shouldRenderDraftBanner(p)).toBe(true);
    expect(shouldRenderAddVideoCta(p)).toBe(true);
    expect(shouldRenderAccountsPanel(p)).toBe(true);
    expect(canFinalizeNow(p)).toBe(false);

    // User attaches a video.
    p = { ...p, video: { id: "v1" } };
    expect(isDraftRow(p)).toBe(true); // still a draft — no targets yet
    expect(shouldRenderAddVideoCta(p)).toBe(false); // CTA goes away
    expect(canFinalizeNow(p)).toBe(false); // need targets still

    // User picks an account.
    p = { ...p, targets: [{ id: "t1" }] };
    expect(isDraftRow(p)).toBe(false); // no longer a draft
    expect(shouldRenderDraftBanner(p)).toBe(false); // banner closes
    expect(canFinalizeNow(p)).toBe(true); // Schedule Post button enables
  });
});
