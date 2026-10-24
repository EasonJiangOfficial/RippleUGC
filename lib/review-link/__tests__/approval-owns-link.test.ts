/**
 * APPROVAL OWNS THE REVIEW LINK (owner 2026-10-23, "do A").
 *
 * Owner, verbatim: "it generated an approval link even though the default was
 * off. The approval was off, and request approval was off, so why did it
 * generate a link for it?" — then picked A: a post has a review link ONLY when
 * its effective approval is on (the creator's own Require approval, or a
 * brand's forced approval). Off means no link, no card, and a link minted
 * while approval was off stops opening — re-checked per request, no data write.
 *
 * Runs the REAL gate, mint, resolver, toggle and surface against one in-memory
 * row, the way `approval-toggle.test.ts` does.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const state = { rows: [] as Record<string, unknown>[] };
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
        async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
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

import { publicReviewLinkAllowed } from "@/lib/review-link/gate";
import { syncReviewLinkForPost } from "@/lib/review-link/auto-mint";
import { resolveReviewLink } from "@/lib/review-link/resolve";
import { applyApprovalToggleToReviewLink } from "@/lib/review-link/approval-toggle";
import { buildReviewLinkSurface } from "@/lib/review-link/surface";
import { REVIEW_LINK_STATE, REVIEW_TOKEN_RE } from "@/lib/review-link/constants";

const POST_ID = "post_a";
const TOKEN = "b".repeat(32);
const NOW = new Date();
const LATER = new Date(NOW.getTime() + 7 * 24 * 3600_000);

/** The brand's own campaign with approval FORCED on. */
const BRAND_FORCED = {
  brandId: "brand-1",
  requireApproval: true,
  approvalMode: "ON_SITE",
  brand: { orgType: "BRAND" },
};

/** A finished video on a creator-owned post. Approval is OFF by default. */
function seed(over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: POST_ID,
    status: "SCHEDULED",
    videoId: "vid_final",
    editedVideoId: null,
    creativePhase: "FEEDBACK",
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    plannedEditRequests: [],
    batchEditRequest: null,
    autoFeedbackOverride: null,
    creatorRequireApproval: false,
    campaign: null,
    reviewPublicId: null,
    reviewLinkVideoId: null,
    reviewLinkCreatedAt: null,
    reviewLinkExpiresAt: null,
    reviewLinkRevokedAt: null,
    user: { reviewLinksDisabled: false, name: "C" },
    ...over,
  };
  h.state.rows = [row];
  return row;
}

/** The same row carrying a live token (minted before this rule existed). */
const LIVE = {
  reviewPublicId: TOKEN,
  reviewLinkVideoId: "vid_final",
  reviewLinkCreatedAt: NOW,
  reviewLinkExpiresAt: LATER,
};

const gateInput = (over: Record<string, unknown> = {}) =>
  ({
    videoId: "vid_final",
    autoFeedbackOverride: null,
    ownerLinksDisabled: false,
    creativePhase: "FEEDBACK",
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    editedVideoId: null,
    plannedEditRequests: [],
    creatorRequireApproval: false,
    campaign: null,
    ...over,
  }) as Parameters<typeof publicReviewLinkAllowed>[0];

beforeEach(() => {
  vi.clearAllMocks();
  h.state.rows = [];
});

describe("the gate: a link only while effective approval is on", () => {
  it("refuses a creator post with Require approval OFF (false or never set)", () => {
    expect(publicReviewLinkAllowed(gateInput({ creatorRequireApproval: false }))).toBe(false);
    expect(publicReviewLinkAllowed(gateInput({ creatorRequireApproval: null }))).toBe(false);
  });

  it("allows a creator post with Require approval ON", () => {
    expect(publicReviewLinkAllowed(gateInput({ creatorRequireApproval: true }))).toBe(true);
  });

  it("allows a brand-forced post even though the creator's own flag is off", () => {
    expect(
      publicReviewLinkAllowed(gateInput({ creatorRequireApproval: null, campaign: BRAND_FORCED })),
    ).toBe(true);
  });

  it("refuses a brand post whose brand has approval off, whatever the creator's flag says", () => {
    expect(
      publicReviewLinkAllowed(
        gateInput({ creatorRequireApproval: true, campaign: { ...BRAND_FORCED, requireApproval: false } }),
      ),
    ).toBe(false);
  });

  it("fails closed when the brand's orgType did not load", () => {
    expect(
      publicReviewLinkAllowed(gateInput({ campaign: { ...BRAND_FORCED, brand: null } })),
    ).toBe(false);
  });
});

describe("mint: no token is ever written while approval is off", () => {
  it("syncReviewLinkForPost (every attach path, the copy click, backfill) skips an approval-off post", async () => {
    const row = seed({ creatorRequireApproval: false });
    const result = await syncReviewLinkForPost(POST_ID);
    expect(result.outcome).toBe("SKIPPED_APPROVAL_OFF");
    expect(result.token).toBeNull();
    expect(row.reviewPublicId).toBeNull();
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("mints when the creator's approval is on", async () => {
    const row = seed({ creatorRequireApproval: true });
    const result = await syncReviewLinkForPost(POST_ID);
    expect(result.outcome).toBe("MINTED");
    expect(row.reviewPublicId).toMatch(REVIEW_TOKEN_RE);
  });

  it("mints when a brand forces approval", async () => {
    const row = seed({ creatorRequireApproval: null, campaign: BRAND_FORCED });
    expect((await syncReviewLinkForPost(POST_ID)).outcome).toBe("MINTED");
    expect(row.reviewPublicId).toMatch(REVIEW_TOKEN_RE);
  });

  it("raw clips are still refused with approval on", async () => {
    seed({ creatorRequireApproval: true, creativePhase: "EDITING", editClaimDueAt: LATER });
    expect((await syncReviewLinkForPost(POST_ID)).outcome).toBe("SKIPPED_RAW_FOOTAGE");
  });
});

describe("resolve: an existing link on an approval-off post stops opening", () => {
  it("answers the switched-off screen (NOT_ENABLED), never a bare NOT_FOUND, and writes nothing", async () => {
    seed({ ...LIVE, creatorRequireApproval: false });
    const resolved = await resolveReviewLink(TOKEN, NOW);
    expect(resolved).toEqual({ kind: "UNAVAILABLE", state: REVIEW_LINK_STATE.NOT_ENABLED });
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("the same link opens with approval on", async () => {
    seed({ ...LIVE, creatorRequireApproval: true });
    expect((await resolveReviewLink(TOKEN, NOW)).kind).toBe("OK");
  });

  it("the same link opens on a brand-forced post", async () => {
    seed({ ...LIVE, creatorRequireApproval: null, campaign: BRAND_FORCED });
    expect((await resolveReviewLink(TOKEN, NOW)).kind).toBe("OK");
  });
});

describe("the toggle keeps its revoke / restore semantics", () => {
  it("turning approval ON on a post that never had a link mints its first one", async () => {
    // The column is committed BEFORE the toggle runs (PATCH /api/posts/[id]).
    const row = seed({ creatorRequireApproval: true });
    expect(await applyApprovalToggleToReviewLink(POST_ID, true)).toBe("MINTED");
    expect(row.reviewPublicId).toMatch(REVIEW_TOKEN_RE);
    expect((await resolveReviewLink(String(row.reviewPublicId), NOW)).kind).toBe("OK");
  });

  it("off revokes; on restores at a NEW url; the old url stays REVOKED", async () => {
    const row = seed({ ...LIVE, creatorRequireApproval: true });
    row.creatorRequireApproval = false;
    expect(await applyApprovalToggleToReviewLink(POST_ID, false)).toBe("REVOKED");
    expect(await resolveReviewLink(TOKEN, NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: REVIEW_LINK_STATE.REVOKED,
    });

    row.creatorRequireApproval = true;
    expect(await applyApprovalToggleToReviewLink(POST_ID, true)).toBe("RESTORED");
    expect(row.reviewPublicId).toMatch(REVIEW_TOKEN_RE);
    expect(row.reviewPublicId).not.toBe(TOKEN);
    expect((await resolveReviewLink(TOKEN, NOW)).kind).toBe("NOT_FOUND");
  });
});

describe("surface: no card at all with approval off", () => {
  const surfaceInput = (over: Record<string, unknown>) =>
    ({
      ...gateInput(),
      reviewPublicId: TOKEN,
      reviewLinkExpiresAt: LATER,
      reviewLinkRevokedAt: null,
      ...over,
    }) as Parameters<typeof buildReviewLinkSurface>[0];

  it("a live token on an approval-off post yields null (no card), not a revoked card", () => {
    expect(buildReviewLinkSurface(surfaceInput({ creatorRequireApproval: false }), NOW)).toBeNull();
  });

  it("a revoked token on an approval-off post yields null too", () => {
    expect(
      buildReviewLinkSurface(
        surfaceInput({ creatorRequireApproval: false, reviewLinkRevokedAt: NOW }),
        NOW,
      ),
    ).toBeNull();
  });

  it("approval on keeps today's ACTIVE card", () => {
    expect(buildReviewLinkSurface(surfaceInput({ creatorRequireApproval: true }), NOW)?.state).toBe(
      "ACTIVE",
    );
  });
});
