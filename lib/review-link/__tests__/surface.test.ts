/**
 * Deriving the authenticated share view — `buildReviewLinkSurface`.
 *
 * Two properties are load-bearing and every test below exists to protect one
 * of them:
 *
 *  1. A DEAD LINK IS NEVER COPYABLE. `url` must be non-null for exactly one
 *     state, ACTIVE. If a refactor ever lets an expired or revoked token reach
 *     the `url` field, the brand copies a URL that 404s the reviewer, and the
 *     token also leaks into page source for nothing.
 *
 *  2. ELIGIBILITY IS THE GATE'S ANSWER, NOT A LOCAL COPY. The two-party
 *     narrowing rule lives in `lib/review-link/gate.ts`. These tests re-assert
 *     its outcomes THROUGH this module so a well-meaning inline
 *     `creatorEnabled || brandEnabled` here would fail loudly.
 */
import { describe, it, expect, vi } from "vitest";
import {
  buildReviewLinkSurface,
  resolveReviewLinkState,
  REVIEW_LINK_RAW_COLUMNS,
} from "@/lib/review-link/surface";

// surface.ts -> token.ts -> @/lib/prisma. Nothing here touches the database
// (buildReviewLinkUrl is a pure env read), but the import graph must resolve.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const NOW = new Date("2026-07-26T12:00:00.000Z");
const TOKEN = "a".repeat(32);

/** An eligible post with a healthy link — the baseline every case mutates. */
function post(over: Partial<Parameters<typeof buildReviewLinkSurface>[0]> = {}) {
  return {
    videoId: "vid_1",
    campaign: { brandId: "brand_1" },
    autoFeedbackOverride: null,
    creatorAutoFeedbackEnabled: true,
    brandAutoFeedbackEnabled: true,
    reviewPublicId: TOKEN,
    reviewLinkExpiresAt: new Date("2026-07-30T12:00:00.000Z"),
    reviewLinkRevokedAt: null,
    ...over,
  };
}

describe("resolveReviewLinkState — the four states", () => {
  it("NONE when no token has ever been minted", () => {
    expect(
      resolveReviewLinkState(
        { reviewPublicId: null, reviewLinkExpiresAt: null, reviewLinkRevokedAt: null },
        NOW,
      ),
    ).toBe("NONE");
  });

  it("ACTIVE when the token is live and unexpired", () => {
    expect(resolveReviewLinkState(post(), NOW)).toBe("ACTIVE");
  });

  it("EXPIRED once the expiry has passed", () => {
    expect(
      resolveReviewLinkState(
        post({ reviewLinkExpiresAt: new Date("2026-07-25T12:00:00.000Z") }),
        NOW,
      ),
    ).toBe("EXPIRED");
  });

  it("EXPIRED exactly AT the expiry instant (boundary is inclusive-dead)", () => {
    expect(resolveReviewLinkState(post({ reviewLinkExpiresAt: NOW }), NOW)).toBe(
      "EXPIRED",
    );
  });

  it("EXPIRED — not ACTIVE — when a token has a NULL expiry (fails closed)", () => {
    expect(
      resolveReviewLinkState(post({ reviewLinkExpiresAt: null }), NOW),
    ).toBe("EXPIRED");
  });

  it("REVOKED when the tombstone is set", () => {
    expect(
      resolveReviewLinkState(post({ reviewLinkRevokedAt: new Date() }), NOW),
    ).toBe("REVOKED");
  });

  it("REVOKED OUTRANKS EXPIRED — matching resolveReviewLink's precedence", () => {
    // A link that was killed and has since also aged out must report the same
    // reason here as the endpoint reports to the reviewer.
    expect(
      resolveReviewLinkState(
        post({
          reviewLinkRevokedAt: new Date("2026-07-20T00:00:00.000Z"),
          reviewLinkExpiresAt: new Date("2026-07-22T00:00:00.000Z"),
        }),
        NOW,
      ),
    ).toBe("REVOKED");
  });
});

describe("buildReviewLinkSurface — a URL exists ONLY for ACTIVE", () => {
  it("ACTIVE carries the absolute URL and the expiry", () => {
    const s = buildReviewLinkSurface(post(), NOW)!;
    expect(s.state).toBe("ACTIVE");
    expect(s.url).toContain(`/review/${TOKEN}`);
    expect(s.expiresAt).toBe("2026-07-30T12:00:00.000Z");
  });

  it("EXPIRED exposes NO url and NO expiry — nothing dead is copyable", () => {
    const s = buildReviewLinkSurface(
      post({ reviewLinkExpiresAt: new Date("2026-07-01T00:00:00.000Z") }),
      NOW,
    )!;
    expect(s.state).toBe("EXPIRED");
    expect(s.url).toBeNull();
    expect(s.expiresAt).toBeNull();
  });

  it("REVOKED exposes NO url — the dead token never reaches the browser", () => {
    const s = buildReviewLinkSurface(
      post({ reviewLinkRevokedAt: new Date("2026-07-24T00:00:00.000Z") }),
      NOW,
    )!;
    expect(s.state).toBe("REVOKED");
    expect(s.url).toBeNull();
  });

  it("NONE exposes no url and is NOT the same as ineligible", () => {
    const s = buildReviewLinkSurface(post({ reviewPublicId: null }), NOW);
    // Eligible-but-unshared must be an object, so the surface can offer the
    // affordance; only INELIGIBLE collapses to null.
    expect(s).not.toBeNull();
    expect(s!.state).toBe("NONE");
    expect(s!.url).toBeNull();
  });

  it("never serializes the raw token under any state", () => {
    for (const over of [
      {},
      { reviewLinkRevokedAt: new Date() },
      { reviewLinkExpiresAt: new Date("2026-01-01T00:00:00.000Z") },
      { reviewPublicId: null },
    ]) {
      const s = buildReviewLinkSurface(post(over), NOW);
      // The token may legitimately appear INSIDE the active URL; what must
      // never appear is a bare token field on the object.
      expect(Object.keys(s ?? {})).toEqual(["state", "url", "expiresAt"]);
    }
  });
});

describe("buildReviewLinkSurface — eligibility (null = render nothing)", () => {
  it("returns null when the post has NO VIDEO in Ripple", () => {
    // `videoId` is the single column both a direct upload and every Drive
    // path write, so this one check covers both sources.
    expect(buildReviewLinkSurface(post({ videoId: null }), NOW)).toBeNull();
  });

  it("returns null for a creator-only campaign (no brand to review for)", () => {
    expect(
      buildReviewLinkSurface(post({ campaign: { brandId: null } }), NOW),
    ).toBeNull();
    expect(buildReviewLinkSurface(post({ campaign: null }), NOW)).toBeNull();
  });

  it("returns null when the CREATOR has auto feedback off", () => {
    expect(
      buildReviewLinkSurface(post({ creatorAutoFeedbackEnabled: false }), NOW),
    ).toBeNull();
  });

  it("returns null when the BRAND has auto feedback off", () => {
    expect(
      buildReviewLinkSurface(post({ brandAutoFeedbackEnabled: false }), NOW),
    ).toBeNull();
  });

  it("a per-post override of false NARROWS an otherwise-eligible post to null", () => {
    expect(
      buildReviewLinkSurface(post({ autoFeedbackOverride: false }), NOW),
    ).toBeNull();
  });

  it("a per-post override of true CANNOT widen a party's standing off", () => {
    // The override may only narrow. If this ever returns a surface, the
    // creator's veto has become decorative.
    expect(
      buildReviewLinkSurface(
        post({ autoFeedbackOverride: true, creatorAutoFeedbackEnabled: false }),
        NOW,
      ),
    ).toBeNull();
    expect(
      buildReviewLinkSurface(
        post({ autoFeedbackOverride: true, brandAutoFeedbackEnabled: false }),
        NOW,
      ),
    ).toBeNull();
  });

  it("ineligibility beats an existing live token", () => {
    // Turning a party off must hide a link that was minted while both were on.
    const s = buildReviewLinkSurface(
      post({ brandAutoFeedbackEnabled: false, reviewPublicId: TOKEN }),
      NOW,
    );
    expect(s).toBeNull();
  });
});

describe("REVIEW_LINK_RAW_COLUMNS", () => {
  it("blanks every raw link column so a response spread cannot leak the token", () => {
    // The overwrite IS the behaviour under test: a route that spreads a raw
    // post row must have every link column blanked by REVIEW_LINK_RAW_COLUMNS
    // coming last. Written as two spreads rather than literal keys + a spread
    // purely so TypeScript doesn't flag TS2783 ("specified more than once") —
    // the key order, and therefore what this asserts, is unchanged.
    const rawRow = {
      id: "post_1",
      reviewPublicId: TOKEN,
      reviewLinkCreatedAt: NOW,
      reviewLinkExpiresAt: NOW,
      reviewLinkRevokedAt: NOW,
    };
    const serialized = JSON.parse(
      JSON.stringify({ ...rawRow, ...REVIEW_LINK_RAW_COLUMNS }),
    );
    expect(serialized).toEqual({ id: "post_1" });
    expect(JSON.stringify(serialized)).not.toContain(TOKEN);
  });
});
