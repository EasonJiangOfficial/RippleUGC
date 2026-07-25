/**
 * THE leak guard for the anonymous public GET.
 *
 * The headline test here asserts the ENTIRE response object by exact equality
 * (`toEqual` against a complete literal). That is deliberate and it is the most
 * valuable test in this feature: `ScheduledPost` is joined to earnings, pay
 * rates, creator PII, other creators' posts, OAuth-bearing ConnectedAccounts
 * and brand-internal notes, so the realistic failure mode is not "we return the
 * wrong value" but "someone widens a select and a money column rides along
 * into a public, unauthenticated response".
 *
 * A subset assertion (`toMatchObject`, or checking individual fields) would
 * pass happily while leaking a newly added key. Exact equality fails the moment
 * the payload grows, forcing a human to look at the new field and decide
 * whether an anonymous stranger may see it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getPublicUrl: vi.fn((p: string) => `https://media.rippleugc.com/${p}`),
}));

vi.mock("@/lib/storage", () => ({ getPublicUrl: mocks.getPublicUrl }));

import {
  toPublicReviewView,
  toPublicStatus,
  availableActionsFor,
  type PublicReviewRow,
} from "@/lib/review-link/public-view";

/**
 * A row that carries a value in EVERY selected column, so the equality
 * assertion below is exercising real data rather than a pile of nulls.
 */
function row(overrides: Partial<PublicReviewRow> = {}): PublicReviewRow {
  return {
    id: "post-1",
    status: "PENDING_APPROVAL",
    description: "Morning routine w/ the new serum ☀️ #ad",
    videoId: "vid-1",
    rejectionReason: null,
    reviewDecidedVia: null,
    reviewLinkExpiresAt: new Date("2026-08-01T00:00:00.000Z"),
    reviewLinkRevokedAt: null,
    autoFeedbackOverride: null,
    user: { name: "Ava Chen", autoFeedbackEnabled: true },
    campaign: {
      name: "Summer Glow Launch",
      brandId: "brand-1",
      brand: { autoFeedbackEnabled: true },
    },
    video: { storagePath: "videos/a.webm", thumbnailPath: "thumbs/a.jpg" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getPublicUrl.mockImplementation(
    (p: string) => `https://media.rippleugc.com/${p}`,
  );
});

describe("toPublicReviewView — exact response shape (leak guard)", () => {
  it("returns EXACTLY these fields and no others", () => {
    // ── If this assertion fails because you ADDED a field, do not just paste
    // the new key in. Ask first: may an anonymous person holding a forwarded
    // URL see it? Money, PII beyond a display name, other posts, other
    // creators, and brand-internal fields are all NO.
    expect(toPublicReviewView(row())).toEqual({
      status: "PENDING",
      availableActions: ["APPROVE", "FEEDBACK"],
      campaignName: "Summer Glow Launch",
      caption: "Morning routine w/ the new serum ☀️ #ad",
      creatorName: "Ava Chen",
      videoUrl: "https://media.rippleugc.com/videos/a.webm",
      thumbnailUrl: "https://media.rippleugc.com/thumbs/a.jpg",
      submittedFeedback: null,
      expiresAt: "2026-08-01T00:00:00.000Z",
    });
  });

  it("has exactly 9 top-level keys — a 10th means something new is public", () => {
    // Belt-and-braces companion to the equality assert: this one fails with a
    // message that names the count, which is a faster read in CI output.
    expect(Object.keys(toPublicReviewView(row())).sort()).toEqual([
      "availableActions",
      "campaignName",
      "caption",
      "creatorName",
      "expiresAt",
      "status",
      "submittedFeedback",
      "thumbnailUrl",
      "videoUrl",
    ]);
  });

  it("never exposes the creator's email, even as a name fallback", () => {
    // The authenticated queue helper `approvalCreatorName` DOES fall back to
    // email. That helper is deliberately not reused on this surface; a
    // nameless creator must come back null, not an email address.
    const view = toPublicReviewView(row({ user: { name: null, autoFeedbackEnabled: true } }));
    expect(view.creatorName).toBeNull();
    expect(JSON.stringify(view)).not.toMatch(/@/);
  });

  it("never exposes the raw internal post status", () => {
    // SCHEDULED / PUBLISHING / PARTIALLY_PUBLISHED are brand-internal
    // pipeline states — they must all collapse to the coarse public status.
    for (const internal of ["SCHEDULED", "PUBLISHING", "PARTIALLY_PUBLISHED"]) {
      const view = toPublicReviewView(row({ status: internal }));
      expect(view.status).toBe("APPROVED");
      expect(JSON.stringify(view)).not.toContain(internal);
    }
  });
});

describe("toPublicReviewView — feedback echo is gated on provenance", () => {
  it("echoes feedback that arrived through the public link", () => {
    const view = toPublicReviewView(
      row({
        status: "REJECTED",
        rejectionReason: "Please cut the intro.",
        reviewDecidedVia: "PUBLIC_LINK",
      }),
    );
    expect(view.status).toBe("CHANGES_REQUESTED");
    expect(view.submittedFeedback).toBe("Please cut the intro.");
  });

  it("does NOT echo a rejectionReason written by an authenticated brand member", () => {
    // This is the difference between showing a reviewer their own message and
    // leaking the brand's private commentary about the creator's work to an
    // anonymous holder of the link.
    const view = toPublicReviewView(
      row({
        status: "REJECTED",
        rejectionReason: "Internal: creator keeps missing the brief, escalate.",
        reviewDecidedVia: null,
      }),
    );
    expect(view.submittedFeedback).toBeNull();
    expect(JSON.stringify(view)).not.toContain("escalate");
  });
});

describe("toPublicReviewView — video availability", () => {
  it("returns null urls when the post has no video", () => {
    const view = toPublicReviewView(row({ video: null }));
    expect(view.videoUrl).toBeNull();
    expect(view.thumbnailUrl).toBeNull();
  });

  it("degrades to null instead of throwing when storage is misconfigured", () => {
    // A media failure must render "video unavailable", never 500 the review.
    mocks.getPublicUrl.mockImplementation(() => {
      throw new Error("no bucket configured");
    });
    const view = toPublicReviewView(row());
    expect(view.videoUrl).toBeNull();
    expect(view.thumbnailUrl).toBeNull();
    // The rest of the payload still resolves so the reviewer sees context.
    expect(view.campaignName).toBe("Summer Glow Launch");
  });
});

describe("toPublicStatus / availableActionsFor", () => {
  it("maps a reasoned reject to CHANGES_REQUESTED and a bare one to CLOSED", () => {
    expect(toPublicStatus("REJECTED", "too long")).toBe("CHANGES_REQUESTED");
    expect(toPublicStatus("REJECTED", null)).toBe("CLOSED");
  });

  it("maps unknown/terminal states to CLOSED rather than leaking them", () => {
    for (const s of ["FAILED", "CANCELLED", "DRAFT", "SOME_FUTURE_STATE"]) {
      expect(toPublicStatus(s, null)).toBe("CLOSED");
    }
  });

  it("offers actions ONLY while genuinely pending", () => {
    expect(availableActionsFor("PENDING")).toEqual(["APPROVE", "FEEDBACK"]);
    expect(availableActionsFor("APPROVED")).toEqual([]);
    expect(availableActionsFor("CHANGES_REQUESTED")).toEqual([]);
    expect(availableActionsFor("CLOSED")).toEqual([]);
  });
});
