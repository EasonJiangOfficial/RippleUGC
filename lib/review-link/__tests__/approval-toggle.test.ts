/**
 * "Require approval before publishing" owns the public review link.
 *
 * Owner, 2026-08-20: "if the user opts out the public link is deleted if they
 * turn it back on the public link is restored".
 *
 * These run the REAL `applyApprovalToggleToReviewLink` and the REAL
 * `resolveReviewLink` against one shared in-memory row, so "the old url stops
 * working" is asserted the way a reviewer actually experiences it — by
 * resolving the token — rather than by inspecting a column and hoping the
 * public surface agrees.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const state = { rows: [] as Record<string, unknown>[] };

  /** Supports the `{ not: null }` filter `approval-toggle.ts` uses. */
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === "object" && "not" in (v as object)) {
        return row[k] !== (v as { not: unknown }).not;
      }
      return row[k] === v;
    });

  const prisma = {
    scheduledPost: {
      findUnique: vi.fn(async (args: { where: Record<string, unknown> }) => {
        const row = state.rows.find((r) => matches(r, args.where)) ?? null;
        return row ? { ...row } : null;
      }),
      updateMany: vi.fn(
        async (args: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const hit = state.rows.filter((r) => matches(r, args.where));
          for (const row of hit) Object.assign(row, args.data);
          return { count: hit.length };
        },
      ),
    },
  };
  return { state, prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));

import { applyApprovalToggleToReviewLink } from "@/lib/review-link/approval-toggle";
import { resolveReviewLink } from "@/lib/review-link/resolve";
import { REVIEW_LINK_STATE, REVIEW_TOKEN_RE } from "@/lib/review-link/constants";

const POST_ID = "post_toggle";
const SHARED_TOKEN = "a".repeat(32);
const NOW = new Date("2026-08-20T12:00:00.000Z");

function seed(over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: POST_ID,
    status: "PENDING_APPROVAL",
    videoId: "vid_final",
    editedVideoId: null,
    creativePhase: "FEEDBACK",
    autoFeedbackOverride: null,
    creatorRequireApproval: true,
    reviewPublicId: SHARED_TOKEN,
    reviewLinkVideoId: "vid_final",
    reviewLinkCreatedAt: NOW,
    reviewLinkExpiresAt: new Date(NOW.getTime() + 7 * 24 * 3600_000),
    reviewLinkRevokedAt: null,
    reviewDecidedVia: null,
    reviewDecidedAt: null,
    user: { reviewLinksDisabled: false },
    ...over,
  };
  h.state.rows = [row];
  return row;
}

const stored = () => h.state.rows[0];

beforeEach(() => {
  vi.clearAllMocks();
  h.state.rows = [];
});

describe("opting OUT deletes the public link", () => {
  it("kills the url a reviewer already holds", async () => {
    seed();
    // The url works before the creator opts out.
    expect((await resolveReviewLink(SHARED_TOKEN, NOW)).kind).toBe("OK");

    expect(await applyApprovalToggleToReviewLink(POST_ID, false)).toBe("REVOKED");

    const after = await resolveReviewLink(SHARED_TOKEN, NOW);
    expect(after.kind).toBe("UNAVAILABLE");
    // The holder is TOLD it was switched off, not handed a bare 404 — the token
    // is kept on the row exactly so this sentence is possible.
    expect(after).toMatchObject({ state: REVIEW_LINK_STATE.REVOKED });
    expect(stored().reviewPublicId).toBe(SHARED_TOKEN);
    expect(stored().reviewLinkRevokedAt).toBeInstanceOf(Date);
  });

  it("is a no-op when there was no live link", async () => {
    seed({ reviewPublicId: null, reviewLinkVideoId: null });
    expect(await applyApprovalToggleToReviewLink(POST_ID, false)).toBe(
      "NOTHING_TO_REVOKE",
    );
  });
});

describe("opting back IN restores a working link", () => {
  it("mints a FRESH token and leaves the old url dead", async () => {
    seed();
    await applyApprovalToggleToReviewLink(POST_ID, false);

    expect(await applyApprovalToggleToReviewLink(POST_ID, true)).toBe("RESTORED");

    const revived = stored().reviewPublicId as string;
    expect(revived).toMatch(REVIEW_TOKEN_RE);
    expect(revived).not.toBe(SHARED_TOKEN);
    expect(stored().reviewLinkRevokedAt).toBeNull();

    // The new url works...
    expect((await resolveReviewLink(revived, new Date(NOW))).kind).toBe("OK");
    // ...and the one the creator had already sent out STAYS dead. Reviving the
    // same token would silently re-arm an inbox nobody re-shared with.
    expect((await resolveReviewLink(SHARED_TOKEN, new Date(NOW))).kind).toBe(
      "NOT_FOUND",
    );
  });

  it("rotates an untombstoned token minted for a video that is no longer attached", async () => {
    // With approval off a video swap does not rotate the token (sync stops at
    // SKIPPED_APPROVAL_OFF). Turning approval ON must not revive the URL minted
    // for the OLD video and show the new one under it.
    seed({ reviewLinkVideoId: "vid_old" });
    expect(await applyApprovalToggleToReviewLink(POST_ID, true)).toBe("MINTED");
    const fresh = stored().reviewPublicId as string;
    expect(fresh).toMatch(REVIEW_TOKEN_RE);
    expect(fresh).not.toBe(SHARED_TOKEN);
    expect(stored().reviewLinkVideoId).toBe("vid_final");
    expect((await resolveReviewLink(SHARED_TOKEN, new Date())).kind).toBe("NOT_FOUND");
  });

  it("does NOT churn a healthy link when the toggle is re-saved ON", async () => {
    seed();
    expect(await applyApprovalToggleToReviewLink(POST_ID, true)).toBe("UNCHANGED");
    expect(stored().reviewPublicId).toBe(SHARED_TOKEN);
  });

  it("does not resurrect a recorded decision — the verdict survives untouched", async () => {
    // A reviewer approved through the link before the creator opted out.
    seed({
      status: "SCHEDULED",
      reviewDecidedVia: "PUBLIC_LINK",
      reviewDecidedAt: NOW,
    });

    await applyApprovalToggleToReviewLink(POST_ID, false);
    await applyApprovalToggleToReviewLink(POST_ID, true);

    // The toggle governs who can REACH the surface, never what was decided on
    // it. Clearing the stamp would strand a SCHEDULED post with no record of
    // why it is scheduled and no `cancelLinkApproval` undo.
    expect(stored().reviewDecidedVia).toBe("PUBLIC_LINK");
    expect(stored().reviewDecidedAt).toEqual(NOW);
    expect(stored().status).toBe("SCHEDULED");
  });
});

describe("raw clips are refused in EVERY toggle state", () => {
  // Owner, 2026-08-19: "the org never sees raw clips".
  const RAW = {
    creativePhase: "EDITING" as const,
    // The named job's claim clock: it, not the column, says these are raw
    // clips at an editor (2026-10-13).
    editClaimDueAt: new Date("2099-01-01T00:00:00Z"),
    videoId: "vid_raw",
    reviewLinkVideoId: "vid_raw",
  };

  it("a restore mints nothing while the footage is still with an editor", async () => {
    seed({ ...RAW, reviewLinkRevokedAt: NOW });
    expect(await applyApprovalToggleToReviewLink(POST_ID, true)).toBe("UNCHANGED");
    expect(stored().reviewPublicId).toBeNull();
  });

  it("an already-minted link stops serving raw footage regardless of the toggle", async () => {
    // Link minted while the cut was finished, then the row went back to an
    // editor. The public view must refuse it whether approval is on or off.
    for (const requireApproval of [true, false]) {
      seed({ ...RAW, reviewPublicId: SHARED_TOKEN, reviewLinkVideoId: "vid_raw" });
      const before = await resolveReviewLink(SHARED_TOKEN, NOW);
      expect(before).toMatchObject({ state: REVIEW_LINK_STATE.NOT_READY });

      await applyApprovalToggleToReviewLink(POST_ID, requireApproval);
      const after = await resolveReviewLink(SHARED_TOKEN, NOW);
      expect(after.kind).toBe("UNAVAILABLE");
      expect(after).not.toMatchObject({ state: REVIEW_LINK_STATE.OK });
    }
  });

  it("an unaccepted editor delivery is refused too", async () => {
    seed({
      creativePhase: "FEEDBACK",
      videoId: "vid_raw",
      editedVideoId: "vid_cut",
      reviewLinkVideoId: "vid_raw",
    });
    expect(await resolveReviewLink(SHARED_TOKEN, NOW)).toMatchObject({
      state: REVIEW_LINK_STATE.NOT_READY,
    });
  });
});
