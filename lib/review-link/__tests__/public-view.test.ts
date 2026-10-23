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
  approvalWasGenuine,
  publishIsInFlight,
  type PublicReviewRow,
} from "@/lib/review-link/public-view";

/** Comfortably ahead of any `scheduledAt` a fixture builds. */
const NOW = new Date("2026-07-30T12:00:00.000Z");
const FUTURE = new Date("2026-07-31T16:00:00.000Z");
const PAST_DUE = new Date("2026-07-29T16:00:00.000Z");

/**
 * A row that carries a value in EVERY selected column, so the equality
 * assertion below is exercising real data rather than a pile of nulls.
 *
 * The default campaign is configured to REQUIRE approval
 * (`requireApproval: true`, `approvalMode: "ON_SITE"` — a real destination,
 * not `"NONE"`), so an unmodified `row()` represents a campaign where a
 * SCHEDULED/PUBLISHING post getting to that state genuinely implies a
 * decision was made. Tests for the "never required approval" bug (below)
 * override `campaign` explicitly rather than relying on this default.
 */
function row(overrides: Partial<PublicReviewRow> = {}): PublicReviewRow {
  return {
    id: "post-1",
    status: "PENDING_APPROVAL",
    description: "Morning routine w/ the new serum ☀️ #ad",
    // Publishing appends these under the caption. The campaign default below
    // is deliberately DIFFERENT so precedence is actually exercised.
    hashtags: "#ad #skincare #glowup",
    referenceVideoType: "TREND_VIDEO",
    referenceVideoId: "trend-1",
    referenceVideoSnapshot: {
      title: "WE all getting bread like this",
      thumbnailUrl: "https://media.rippleugc.com/inspiration/ref.jpg",
      postUrl: "https://www.instagram.com/reel/DcPfoArAYQ4/",
      platform: "INSTAGRAM",
      // Present on the row and NEVER on the wire — a signed third-party CDN
      // URL carrying an access token. Asserted below.
      videoUrl: "https://scontent.cdninstagram.com/o1/v/t2/f2/m86/SIGNED?oe=6A8865DA",
      createdAt: "2026-07-24T04:00:06.540Z",
    },
    videoId: "vid-1",
    // Decision-only columns (never serialized). A finished video by default:
    // no editor phase, no unaccepted delivery.
    creativePhase: "NOT_STARTED",
    editedVideoId: null,
    // Genuinely in flight by default: future-dated AND enqueued. The stalled
    // case (past-due with no job) is the NEW honesty bug and every test for it
    // overrides both fields explicitly rather than leaning on this default.
    scheduledAt: FUTURE,
    publishJobId: "post-post-1-1753800000000",
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    reviewLinkExpiresAt: new Date("2026-08-01T00:00:00.000Z"),
    reviewLinkRevokedAt: null,
    autoFeedbackOverride: null,
    user: { name: "Ava Chen", reviewLinksDisabled: false },
    campaign: {
      name: "Summer Glow Launch",
      brandId: "brand-1",
      approvalMode: "ON_SITE",
      requireApproval: true,
      defaultHashtags: "#campaigndefault",
    },
    video: { storagePath: "videos/a.webm", thumbnailPath: "thumbs/a.jpg" },
    // Two targets on the SAME platform, so the dedupe below is real.
    targets: [
      { connectedAccount: { platform: "INSTAGRAM" } },
      { connectedAccount: { platform: "INSTAGRAM" } },
    ],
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
      // DENY joined APPROVE and FEEDBACK on 2026-07-26 — the owner asked for
      // "approve the video or deny it", and a deny that required a written
      // paragraph (which is all `FEEDBACK` was) is not a deny button.
      availableActions: ["APPROVE", "DENY", "FEEDBACK"],
      // A BOOLEAN CONSEQUENCE OF THE BUTTON, never an amount, a plan or a
      // balance — the same class as `availableActions`. Derived from
      // `premiumRail`, which is itself never serialized. See the cases further
      // down that pin both directions.
      approveSpendsCredits: false,
      campaignName: "Summer Glow Launch",
      caption: "Morning routine w/ the new serum ☀️ #ad",
      creatorName: "Ava Chen",
      videoUrl: "https://media.rippleugc.com/videos/a.webm",
      thumbnailUrl: "https://media.rippleugc.com/thumbs/a.jpg",
      submittedFeedback: null,
      expiresAt: "2026-08-01T00:00:00.000Z",
      // The post's own tags WIN over the campaign default, split and normalised
      // exactly as the publisher will emit them.
      hashtags: ["#ad", "#skincare", "#glowup"],
      // Deduped. Platform ENUM only — never the ConnectedAccount behind it.
      platforms: ["INSTAGRAM"],
      // Serialized as of 2026-08-23: a reviewer cannot consent to an
      // irreversible publish on a date nobody showed them.
      scheduledAt: "2026-07-31T16:00:00.000Z",
      reference: {
        title: "WE all getting bread like this",
        thumbnailUrl: "https://media.rippleugc.com/inspiration/ref.jpg",
        postUrl: "https://www.instagram.com/reel/DcPfoArAYQ4/",
        platform: "INSTAGRAM",
        // No live overlay was passed, so every stat is null rather than 0 —
        // "no numbers" must stay distinguishable from "zero".
        creatorHandle: null,
        hook: null,
        postedAt: null,
        viewCount: null,
        likeCount: null,
        commentCount: null,
      },
    });
  });

  it("has exactly 13 top-level keys — a 14th means something new is public", () => {
    // Belt-and-braces companion to the equality assert: this one fails with a
    // message that names the count, which is a faster read in CI output.
    expect(Object.keys(toPublicReviewView(row())).sort()).toEqual([
      "approveSpendsCredits",
      "availableActions",
      "campaignName",
      "caption",
      "creatorName",
      "expiresAt",
      "hashtags",
      "platforms",
      "reference",
      "scheduledAt",
      "status",
      "submittedFeedback",
      "thumbnailUrl",
      "videoUrl",
    ]);
  });

  it("never serializes publishJobId — the queue is not public", () => {
    // `scheduledAt` was promoted to the wire on 2026-08-23; `publishJobId`
    // explicitly was NOT. It is a BullMQ job id and tells an anonymous holder
    // about our queue.
    expect(JSON.stringify(toPublicReviewView(row()))).not.toContain(
      "post-post-1-1753800000000",
    );
  });

  it("never serializes the reference's signed third-party media URL", () => {
    // The snapshot carries a direct CDN URL with an embedded access token. The
    // permalink is what a reviewer wants; the signed URL is a credential.
    const json = JSON.stringify(toPublicReviewView(row()));
    expect(json).not.toContain("SIGNED");
    expect(json).not.toContain("scontent.cdninstagram.com");
    expect(json).toContain("https://www.instagram.com/reel/DcPfoArAYQ4/");
  });

  it("has exactly 10 reference keys — the snapshot's extras stay off the wire", () => {
    expect(
      Object.keys(toPublicReviewView(row()).reference ?? {}).sort(),
    ).toEqual([
      "commentCount",
      "creatorHandle",
      "hook",
      "likeCount",
      "platform",
      "postUrl",
      "postedAt",
      "thumbnailUrl",
      "title",
      "viewCount",
    ]);
  });

  it("never exposes the creator's email, even as a name fallback", () => {
    // The authenticated queue helper `approvalCreatorName` DOES fall back to
    // email. That helper is deliberately not reused on this surface; a
    // nameless creator must come back null, not an email address.
    const view = toPublicReviewView(row({ user: { name: null, reviewLinksDisabled: false } }));
    expect(view.creatorName).toBeNull();
    expect(JSON.stringify(view)).not.toMatch(/@/);
  });
});

/**
 * The four fields added on 2026-08-23. The owner's complaint was that the page
 * was bland because it withheld what a reviewer needs: "captions should show
 * up, hashtags, etc" and "if there's a reference video attached to this page
 * then it should show up with the stats".
 */
describe("toPublicReviewView — what actually publishes", () => {
  it("falls back to the campaign default when the post carries no hashtags", () => {
    // Same precedence as `resolvePublishHashtags`, which is the single
    // chokepoint every publish path flows through. Showing the row's own tags
    // when the DEFAULT is what posts would be showing the reviewer a caption
    // that never ships.
    expect(toPublicReviewView(row({ hashtags: null })).hashtags).toEqual([
      "#campaigndefault",
    ]);
    expect(toPublicReviewView(row({ hashtags: "   " })).hashtags).toEqual([
      "#campaigndefault",
    ]);
  });

  it("is an empty list when neither the post nor the campaign has any", () => {
    const view = toPublicReviewView(
      row({
        hashtags: null,
        campaign: {
          name: "Summer Glow Launch",
          brandId: "brand-1",
          approvalMode: "ON_SITE",
          requireApproval: true,
          defaultHashtags: null,
        },
      }),
    );
    expect(view.hashtags).toEqual([]);
  });

  it("gives a bare token its # back", () => {
    // The reviewer is being asked to read these AS hashtags — several are paid
    // disclosure tags — so a token that lost its sigil upstream must not render
    // as an ordinary word.
    expect(toPublicReviewView(row({ hashtags: "ad #skincare" })).hashtags).toEqual([
      "#ad",
      "#skincare",
    ]);
  });

  it("dedupes platforms, keeps order, and never leaks the account", () => {
    const view = toPublicReviewView(
      row({
        targets: [
          { connectedAccount: { platform: "TIKTOK" } },
          { connectedAccount: { platform: "INSTAGRAM" } },
          { connectedAccount: { platform: "TIKTOK" } },
          { connectedAccount: null },
        ],
      }),
    );
    expect(view.platforms).toEqual(["TIKTOK", "INSTAGRAM"]);
    // Structural proof that only the enum crossed: the select names one scalar.
    expect(JSON.stringify(view)).not.toContain("connectedAccount");
  });

  it("is an empty platform list when the post has no targets", () => {
    expect(toPublicReviewView(row({ targets: [] })).platforms).toEqual([]);
  });

  it("returns no reference when none is attached", () => {
    const view = toPublicReviewView(
      row({ referenceVideoType: null, referenceVideoId: null, referenceVideoSnapshot: null }),
    );
    expect(view.reference).toBeNull();
  });

  it("returns no reference when the pointer survives but nothing else did", () => {
    // A loose pointer with a dead snapshot and a dead source row must read as
    // "none on file", not as a blank card the reviewer cannot interpret.
    const view = toPublicReviewView(
      row({ referenceVideoSnapshot: null }),
      NOW,
      null,
    );
    expect(view.reference).toBeNull();
  });

  it("overlays the live stats onto the snapshot", () => {
    const view = toPublicReviewView(row(), NOW, {
      creatorHandle: "steveknowsfr",
      hook: "I emailed every single millionaire in the world.",
      postedAt: new Date("2026-07-24T00:39:25.000Z"),
      viewCount: 15012,
      likeCount: 416,
      commentCount: 7,
    });
    expect(view.reference).toEqual({
      title: "WE all getting bread like this",
      thumbnailUrl: "https://media.rippleugc.com/inspiration/ref.jpg",
      postUrl: "https://www.instagram.com/reel/DcPfoArAYQ4/",
      platform: "INSTAGRAM",
      creatorHandle: "steveknowsfr",
      hook: "I emailed every single millionaire in the world.",
      postedAt: "2026-07-24T00:39:25.000Z",
      viewCount: 15012,
      likeCount: 416,
      commentCount: 7,
    });
  });

  it("reports a zero metric as null, not as the number 0", () => {
    // 23% of referenced rows lose their source. A row that never got a metric
    // reads 0 in the database, and "0 views" is a claim we cannot support.
    const view = toPublicReviewView(row(), NOW, {
      creatorHandle: null,
      hook: null,
      postedAt: null,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
    });
    expect(view.reference?.viewCount).toBeNull();
    expect(view.reference?.likeCount).toBeNull();
    expect(view.reference?.commentCount).toBeNull();
  });

  it("serializes scheduledAt, and null when there is none", () => {
    expect(toPublicReviewView(row()).scheduledAt).toBe("2026-07-31T16:00:00.000Z");
    expect(toPublicReviewView(row({ scheduledAt: null })).scheduledAt).toBeNull();
  });

  it("never exposes the raw internal post status", () => {
    // SCHEDULED / PUBLISHING are brand-internal pipeline states — they must
    // collapse to the coarse public status.
    //
    // UPDATED 2026-07-30 (cross-review finding 3): these rows have NO
    // `reviewDecidedVia`, so they are no longer reported as APPROVED just
    // because the fixture's campaign has `requireApproval: true` — campaign
    // config is not evidence about a specific post (see `approvalWasGenuine`).
    // The property THIS test exists for is unchanged and still asserted: the
    // raw internal enum never reaches the wire.
    // NOTE the same substring trap the PUBLISHED case below documents applies
    // here now: "SCHEDULED_NO_APPROVAL_NEEDED" CONTAINS the literal
    // "SCHEDULED", so `not.toContain` would fail on a correct implementation.
    // Pin the one allowed value instead — the stronger check.
    for (const internal of ["SCHEDULED", "PUBLISHING"]) {
      const view = toPublicReviewView(row({ status: internal }));
      expect(view.status).toBe("SCHEDULED_NO_APPROVAL_NEEDED");
      expect(view.status).not.toBe(internal);
      expect(view.availableActions).toEqual([]);
    }
    // A row WITH genuine link provenance still reports APPROVED — and here the
    // substring check IS meaningful, because "APPROVED" shares no substring
    // with the internal enum values.
    for (const internal of ["SCHEDULED", "PUBLISHING"]) {
      const view = toPublicReviewView(
        row({ status: internal, reviewDecidedVia: "PUBLIC_LINK" }),
      );
      expect(view.status).toBe("APPROVED");
      expect(JSON.stringify(view)).not.toContain(internal);
    }
    // REWRITTEN 2026-07-26: PUBLISHED / PARTIALLY_PUBLISHED used to collapse
    // into "APPROVED" alongside the pre-publish states. They now report
    // ALREADY_PUBLISHED. The privacy property this case exists for is
    // unchanged and still asserted — the raw internal enum never reaches the
    // wire — but claiming "Approved" for a video that shipped with no decision
    // was a lie the auto-minted link would have told 2,005 times.
    //
    // NOTE the leak assertion here is an EXACT-VALUE check, not a substring
    // one: "ALREADY_PUBLISHED" contains the literal "PUBLISHED", so a
    // `not.toContain` would fail on a correct implementation. Exact equality is
    // the stronger check anyway — it pins the one value allowed on the wire
    // rather than merely ruling out one spelling.
    for (const internal of ["PUBLISHED", "PARTIALLY_PUBLISHED"]) {
      const view = toPublicReviewView(row({ status: internal }));
      expect(view.status).toBe("ALREADY_PUBLISHED");
      expect(view.status).not.toBe(internal);
      expect(view.availableActions).toEqual([]);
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

  // ── Feedback is orthogonal to the decision (2026-07-30) ──────────────────

  it("echoes a note left with an APPROVAL — the case rejectionReason cannot express", () => {
    // `handleApprovalDecision` nulls `rejectionReason` on every approve, so
    // before `reviewFeedback` existed an approving reviewer's note had nowhere
    // to live and nothing to echo.
    const view = toPublicReviewView(
      row({
        status: "SCHEDULED",
        rejectionReason: null,
        reviewFeedback: "Great — punchier hook next time.",
        reviewDecidedVia: "PUBLIC_LINK",
      }),
    );
    expect(view.status).toBe("APPROVED");
    expect(view.submittedFeedback).toBe("Great — punchier hook next time.");
  });

  it("prefers reviewFeedback over rejectionReason when both are set", () => {
    const view = toPublicReviewView(
      row({
        status: "REJECTED",
        rejectionReason: "older text",
        reviewFeedback: "the reviewer's actual words",
        reviewDecidedVia: "PUBLIC_LINK",
      }),
    );
    expect(view.submittedFeedback).toBe("the reviewer's actual words");
  });

  it("does NOT echo reviewFeedback without PUBLIC_LINK provenance", () => {
    // The gate is unchanged and still wraps BOTH columns.
    const view = toPublicReviewView(
      row({
        status: "SCHEDULED",
        reviewFeedback: "internal note",
        reviewDecidedVia: null,
      }),
    );
    expect(view.submittedFeedback).toBeNull();
    expect(JSON.stringify(view)).not.toContain("internal note");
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
  it("maps a reasoned reject to CHANGES_REQUESTED and a bare one to DENIED", () => {
    // REWRITTEN 2026-07-26. A reasonless reject used to collapse to the generic
    // "CLOSED", which was fine when the only way to reject was to write a
    // reason. Now that a bare Deny button exists, reporting a successful deny
    // as "closed" would leave the reviewer with no confirmation their answer
    // registered. The reasoned branch is unchanged.
    //
    // `approvalWasRequired` (3rd arg) is irrelevant to the REJECTED branch —
    // passed `false` here to prove that.
    expect(toPublicStatus("REJECTED", "too long", false)).toBe(
      "CHANGES_REQUESTED",
    );
    expect(toPublicStatus("REJECTED", null, false)).toBe("DENIED");
  });

  it("separates ALREADY-LIVE from APPROVED", () => {
    // The honest-status rule. Pre-publish states read APPROVED ONLY when a
    // decision is known to have been made; published states must NEVER read
    // APPROVED, because auto-minting hands out links on 2,005 rows whose
    // video shipped with no decision at all.
    expect(toPublicStatus("SCHEDULED", null, true)).toBe("APPROVED");
    expect(toPublicStatus("PUBLISHING", null, true)).toBe("APPROVED");
    expect(toPublicStatus("PUBLISHED", null, true)).toBe("ALREADY_PUBLISHED");
    expect(toPublicStatus("PARTIALLY_PUBLISHED", null, true)).toBe(
      "ALREADY_PUBLISHED",
    );
    // PUBLISHED/PARTIALLY_PUBLISHED collapse to ALREADY_PUBLISHED regardless
    // of `approvalWasRequired` — the "already live" fact outranks it.
    expect(toPublicStatus("PUBLISHED", null, false)).toBe("ALREADY_PUBLISHED");
  });

  // ── FIX 1: "SCHEDULED must not read as APPROVED when none was ever
  // required" ────────────────────────────────────────────────────────────
  //
  // This is the owner-reported bug: a video he had JUST uploaded, that
  // nobody had reviewed, showed "Approved" on the public page. Root cause —
  // every campaign in production has `approvalMode: "NONE"` and
  // `requireApproval: false`, so `postNeedsApproval` (lib/approval/gate.ts)
  // is false everywhere and no post ever enters PENDING_APPROVAL; every post
  // goes straight to SCHEDULED, which `toPublicStatus` used to map
  // unconditionally to "APPROVED".
  it("reports SCHEDULED as SCHEDULED_NO_APPROVAL_NEEDED, not APPROVED, when approval was never required", () => {
    expect(toPublicStatus("SCHEDULED", null, false)).toBe(
      "SCHEDULED_NO_APPROVAL_NEEDED",
    );
    expect(toPublicStatus("PUBLISHING", null, false)).toBe(
      "SCHEDULED_NO_APPROVAL_NEEDED",
    );
    expect(toPublicStatus("SCHEDULED", null, false)).not.toBe("APPROVED");
  });

  it("toPublicReviewView: a SCHEDULED post on a NONE-approval campaign does not report as approved", () => {
    // The exact shape of the owner's bug, driven through the real end-to-end
    // helper rather than the raw boolean.
    const view = toPublicReviewView(
      row({
        status: "SCHEDULED",
        rejectionReason: null,
    reviewFeedback: null,
        reviewDecidedVia: null,
        campaign: {
          name: "Summer Glow Launch",
          brandId: "brand-1",
          approvalMode: "NONE",
          requireApproval: false,
        },
      }),
    );
    expect(view.status).toBe("SCHEDULED_NO_APPROVAL_NEEDED");
    expect(view.status).not.toBe("APPROVED");
    // No buttons on this status either — it is not actionable.
    expect(view.availableActions).toEqual([]);
  });

  it("toPublicReviewView: PUBLISHING on a requireApproval:false campaign is also honest", () => {
    const view = toPublicReviewView(
      row({
        status: "PUBLISHING",
        campaign: {
          name: "Summer Glow Launch",
          brandId: "brand-1",
          approvalMode: "ON_SITE", // a mode is set, but the force-enable is off
          requireApproval: false,
        },
      }),
    );
    expect(view.status).toBe("SCHEDULED_NO_APPROVAL_NEEDED");
  });

  it("approvalWasGenuine: reviewDecidedVia=PUBLIC_LINK is proof, independent of current campaign settings", () => {
    // A post genuinely decided through the public link stays APPROVED even
    // if the campaign's approval requirement is later turned off — the
    // decision already happened and is not retroactively erased by a
    // settings change.
    const decidedRow = row({
      status: "SCHEDULED",
      reviewDecidedVia: "PUBLIC_LINK",
      campaign: {
        name: "Summer Glow Launch",
        brandId: "brand-1",
        approvalMode: "NONE",
        requireApproval: false,
      },
    });
    expect(approvalWasGenuine(decidedRow)).toBe(true);
    expect(toPublicReviewView(decidedRow).status).toBe("APPROVED");
  });

  it("approvalWasGenuine: fails CLOSED (false) when campaign data is missing or null", () => {
    expect(
      approvalWasGenuine(row({ status: "SCHEDULED", campaign: null })),
    ).toBe(false);
  });

  it("maps unknown/terminal states to CLOSED rather than leaking them", () => {
    for (const s of ["FAILED", "CANCELLED", "DRAFT", "SOME_FUTURE_STATE"]) {
      expect(toPublicStatus(s, null, true)).toBe("CLOSED");
      expect(toPublicStatus(s, null, false)).toBe("CLOSED");
    }
  });

  it("offers actions ONLY while genuinely pending — including the stalled status", () => {
    expect(availableActionsFor("NO_APPROVAL_NEEDED")).toEqual([]);
  });

  it("offers actions ONLY while genuinely pending", () => {
    // The "posts not awaiting a decision" rule, pinned. Every non-PENDING
    // status renders the video with an honest label and NO buttons — the link
    // is minted for every row with a video, so this empty list is still what
    // the large majority of links show. (When this was written not one
    // production row was PENDING_APPROVAL; the creator-side approval toggle
    // added on 2026-07-30 changes that, which is exactly why the PENDING case
    // below is now a load-bearing guard rather than dead code.)
    expect(availableActionsFor("PENDING")).toEqual([
      "APPROVE",
      "DENY",
      "FEEDBACK",
    ]);
    expect(availableActionsFor("APPROVED")).toEqual([]);
    expect(availableActionsFor("ALREADY_PUBLISHED")).toEqual([]);
    expect(availableActionsFor("SCHEDULED_NO_APPROVAL_NEEDED")).toEqual([]);
    expect(availableActionsFor("CHANGES_REQUESTED")).toEqual([]);
    expect(availableActionsFor("DENIED")).toEqual([]);
    expect(availableActionsFor("CLOSED")).toEqual([]);
  });

  /**
   * The CREATOR-HELD row — the shape the owner's request produces, and the
   * one the review page must render as actionable.
   *
   * A post held by the creator's own "Require approval" toggle on a campaign
   * with NO brand looks like this: PENDING_APPROVAL, campaign approval off
   * (the brand columns are irrelevant — there is no brand), no publish job.
   * `toPublicStatus` must call it PENDING and `availableActionsFor` must offer
   * the buttons, because on these rows the person holding the link IS the
   * approver. This is deliberately asserted on a row that is NOT
   * brand-configured, so it fails if anyone ever reintroduces a campaign-config
   * precondition on the actionable path.
   */
  it("a CREATOR-held post on a campaign with no brand is PENDING and fully actionable", () => {
    const status = toPublicStatus(
      "PENDING_APPROVAL",
      null,
      approvalWasGenuine(
        row({
          status: "PENDING_APPROVAL",
          reviewDecidedVia: null,
          publishJobId: null,
          campaign: {
            name: "Personal Brand",
            brandId: null,
            approvalMode: "NONE",
            requireApproval: false,
          },
        }),
      ),
      /* dispatchIsInFlight */ false,
    );

    expect(status).toBe("PENDING");
    expect(availableActionsFor(status)).toEqual(["APPROVE", "DENY", "FEEDBACK"]);
  });

  it("the full public view of a creator-held row offers the buttons", () => {
    const view = toPublicReviewView(
      row({
        status: "PENDING_APPROVAL",
        reviewDecidedVia: null,
        publishJobId: null,
        scheduledAt: PAST_DUE,
        campaign: {
          name: "Personal Brand",
          brandId: null,
          approvalMode: "NONE",
          requireApproval: false,
        },
      }),
      NOW,
    );

    expect(view.status).toBe("PENDING");
    expect(view.availableActions).toEqual(["APPROVE", "DENY", "FEEDBACK"]);
  });
});

/**
 * ────────────────────────────────────────────────────────────────────────────
 * "ON ITS WAY AS SCHEDULED" MUST BE TRUE WHEN WE SAY IT
 *
 * `SCHEDULED_NO_APPROVAL_NEEDED` fixed the "Approved" lie but replaced it with
 * a smaller one: its copy asserts "so it's on its way as scheduled". Measured
 * read-only in production 2026-07-30: of 64 live SCHEDULED/PUBLISHING links,
 * 60 are future-dated WITH a `publishJobId` (the copy is true for them) and 4
 * are PAST-DUE with `publishJobId = null` — never enqueued, ~14h overdue,
 * including the owner's own "Personal Brand" row. Nothing is on its way for
 * those four, so the sentence is factually false.
 *
 * The split is clean (0 future-without-job, 0 past-due-with-job), which is what
 * makes it safe to derive from exactly these two columns.
 * ────────────────────────────────────────────────────────────────────────────
 */
describe("publishIsInFlight — is the post actually going anywhere?", () => {
  it("a future-dated post with a queued job IS in flight", () => {
    expect(
      publishIsInFlight({ scheduledAt: FUTURE, publishJobId: "job-1" }, NOW),
    ).toBe(true);
  });

  it("a PAST-DUE post with NO job is NOT in flight — the owner's row", () => {
    // scheduledAt 2026-07-29T16:00Z, read at 2026-07-30T12:00Z, publishJobId
    // null: exactly the shape of the four stalled production rows.
    expect(
      publishIsInFlight({ scheduledAt: PAST_DUE, publishJobId: null }, NOW),
    ).toBe(false);
  });

  it("a past-due post that IS enqueued is still in flight (the worker has it)", () => {
    expect(
      publishIsInFlight({ scheduledAt: PAST_DUE, publishJobId: "job-2" }, NOW),
    ).toBe(true);
  });

  it("a future-dated post with no job yet is in flight — its time has not come", () => {
    expect(
      publishIsInFlight({ scheduledAt: FUTURE, publishJobId: null }, NOW),
    ).toBe(true);
  });
});

describe("toPublicStatus — a stalled post must not claim forward motion", () => {
  it("SCHEDULED + past-due + unenqueued => NO_APPROVAL_NEEDED, not SCHEDULED_NO_APPROVAL_NEEDED", () => {
    expect(toPublicStatus("SCHEDULED", null, false, false)).toBe(
      "NO_APPROVAL_NEEDED",
    );
    // The whole point: it must NOT be the status whose copy says "on its way".
    expect(toPublicStatus("SCHEDULED", null, false, false)).not.toBe(
      "SCHEDULED_NO_APPROVAL_NEEDED",
    );
    // ...and it must not have regressed to the ORIGINAL #1173 bug either.
    expect(toPublicStatus("SCHEDULED", null, false, false)).not.toBe("APPROVED");
  });

  it("keeps today's copy for a genuinely in-flight post", () => {
    expect(toPublicStatus("SCHEDULED", null, false, true)).toBe(
      "SCHEDULED_NO_APPROVAL_NEEDED",
    );
    expect(toPublicStatus("PUBLISHING", null, false, true)).toBe(
      "SCHEDULED_NO_APPROVAL_NEEDED",
    );
  });

  it("a GENUINE approval still reports APPROVED even when the dispatch stalled", () => {
    // Approval provenance is about who decided, not about whether the queue is
    // healthy. A real reviewer decision must not be downgraded by a stall.
    expect(toPublicStatus("SCHEDULED", null, true, false)).toBe("APPROVED");
  });
});

describe("toPublicReviewView — the owner's stalled row, end to end", () => {
  /** The production row, reconstructed from the measured columns. */
  function ownersRow(): PublicReviewRow {
    return row({
      status: "SCHEDULED",
      scheduledAt: PAST_DUE,
      publishJobId: null,
      reviewDecidedVia: null,
      campaign: {
        name: "Personal Brand",
        brandId: null,
        approvalMode: "NONE",
        requireApproval: false,
      },
    });
  }

  it("does not tell the reviewer the video is on its way", () => {
    expect(toPublicReviewView(ownersRow(), NOW).status).toBe(
      "NO_APPROVAL_NEEDED",
    );
  });

  it("offers no actions it cannot honor", () => {
    expect(toPublicReviewView(ownersRow(), NOW).availableActions).toEqual([]);
  });

  it("STILL prints no publish date for the stalled row, and no job id ever", () => {
    // `scheduledAt` reached the wire on 2026-08-23 so the reviewer can see what
    // Approve commits them to. It must NOT reach it HERE. This row is past due
    // with nothing enqueued: printing its date would tell the reviewer the
    // video publishes at a moment that has already gone by, which is the exact
    // lie `NO_APPROVAL_NEEDED` was split out to stop.
    const view = toPublicReviewView(ownersRow(), NOW) as unknown as Record<
      string,
      unknown
    >;
    expect(view.scheduledAt).toBeNull();
    expect(view).not.toHaveProperty("publishJobId");
    expect(JSON.stringify(view)).not.toContain("2026-07-29");
    expect(Object.keys(view).sort()).toEqual([
      "approveSpendsCredits",
      "availableActions",
      "campaignName",
      "caption",
      "creatorName",
      "expiresAt",
      "hashtags",
      "platforms",
      "reference",
      "scheduledAt",
      "status",
      "submittedFeedback",
      "thumbnailUrl",
      "videoUrl",
    ]);
    expect(view).not.toHaveProperty("premiumRail");
  });

  it("a future-dated enqueued row on the same campaign keeps the scheduled copy", () => {
    // The 60 rows for which today's sentence is true must be untouched.
    const view = toPublicReviewView(
      row({
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        publishJobId: "job-9",
        reviewDecidedVia: null,
        campaign: {
          name: "Personal Brand",
          brandId: null,
          approvalMode: "NONE",
          requireApproval: false,
        },
      }),
      NOW,
    );
    expect(view.status).toBe("SCHEDULED_NO_APPROVAL_NEEDED");
  });
});

/**
 * ────────────────────────────────────────────────────────────────────────────
 * CROSS-REVIEW FINDING 3 — campaign CONFIG is not evidence about a POST.
 *
 * `approvalWasGenuine` used to fall back to the campaign's CURRENT
 * `requireApproval` + `approvalMode` when there was no public-link proof. That
 * reads live config as though it were a fact about this specific post, and it
 * is retroactive: a post that went SCHEDULED while approval was OFF starts
 * reporting "Approved" the moment the brand later turns approval ON, even
 * though already-scheduled posts are never re-held and nobody ever approved it.
 *
 * Latent in production today only because every campaign has approval off —
 * it arms itself the first time the owner enables approval on any campaign.
 *
 * Provenance must therefore come from the ROW (`reviewDecidedVia`), never from
 * config. The cost is under-claiming a genuine authenticated dashboard
 * approval as "no approval needed", which this file's header already rules is
 * the safe direction; over-claiming is the bug the status exists to prevent.
 * ────────────────────────────────────────────────────────────────────────────
 */
describe("approvalWasGenuine — per-post provenance ONLY, never campaign config", () => {
  it("does NOT claim approval just because the campaign now requires it", () => {
    const retroactive = row({
      status: "SCHEDULED",
      reviewDecidedVia: null, // nobody ever decided through the link
      campaign: {
        name: "Summer Glow Launch",
        brandId: "brand-1",
        // The brand flipped these ON after the post was already scheduled.
        approvalMode: "ON_SITE",
        requireApproval: true,
      },
    });
    expect(approvalWasGenuine(retroactive)).toBe(false);
    expect(toPublicReviewView(retroactive, NOW).status).not.toBe("APPROVED");
  });

  it("still honours real PUBLIC_LINK proof", () => {
    expect(
      approvalWasGenuine(row({ status: "SCHEDULED", reviewDecidedVia: "PUBLIC_LINK" })),
    ).toBe(true);
  });
});

/**
 * The owner-reported end of the creator-approval bug (2026-07-30).
 *
 * The complaint was about the REVIEW PAGE: "I switch approval on and the review
 * link still says No approval needed." The root cause was upstream — the post
 * never reached PENDING_APPROVAL, because the PATCH route had no
 * creator-flag hold trigger — but the claim that fixing the route is SUFFICIENT
 * is a claim about THIS module, so it is asserted here rather than assumed.
 *
 * The fixture is the owner's actual campaign shape: `brandId: null`,
 * `requireApproval: false`, `approvalMode: "NONE"` — a self-owned "Personal
 * Brand" campaign with no brand gate anywhere. That is precisely the row a
 * config-based inference would call "no approval needed", and precisely the row
 * that must now render as actionable.
 *
 * Note what is NOT changed: `approvalWasGenuine` still refuses to read
 * `creatorRequireApproval` (#1173 — "under-claiming a decision is safe,
 * over-claiming one is the bug"), so a RELEASED creator-held post reports
 * SCHEDULED_NO_APPROVAL_NEEDED rather than falsely claiming someone signed off.
 */
describe("a CREATOR-held post renders as actionable on the public review page", () => {
  /** The owner's campaign: no brand, no brand-side approval config at all. */
  const OWN_CAMPAIGN = {
    name: "Personal Brand",
    brandId: null,
    approvalMode: "NONE",
    requireApproval: false,
  };

  it("PENDING_APPROVAL ⇒ PENDING, with APPROVE/DENY/FEEDBACK offered", () => {
    const held = row({
      status: "PENDING_APPROVAL",
      publishJobId: null, // a held post has no publish job
      campaign: OWN_CAMPAIGN,
    });

    const view = toPublicReviewView(held, NOW);

    expect(view.status).toBe("PENDING");
    // The exact regression: this used to be "NO_APPROVAL_NEEDED" with an empty
    // action list, because the post never got out of SCHEDULED.
    expect(view.availableActions).toEqual(["APPROVE", "DENY", "FEEDBACK"]);
  });

  it("the coarse status mapper does not consult campaign config to get there", () => {
    // Same status, no genuine approval, no brand config — still PENDING.
    expect(toPublicStatus("PENDING_APPROVAL", null, false, false)).toBe("PENDING");
    expect(availableActionsFor("PENDING")).toEqual([
      "APPROVE",
      "DENY",
      "FEEDBACK",
    ]);
  });

  it("a SCHEDULED post on the same campaign is still NOT actionable", () => {
    // The contrast case — this is what the owner was seeing, and it stays
    // correct for a post that genuinely is not held.
    const notHeld = row({
      status: "SCHEDULED",
      reviewDecidedVia: null,
      campaign: OWN_CAMPAIGN,
    });

    const view = toPublicReviewView(notHeld, NOW);

    expect(view.status).toBe("SCHEDULED_NO_APPROVAL_NEEDED");
    expect(view.availableActions).toEqual([]);
  });

  it("releasing a creator-held post does NOT retroactively claim an approval", () => {
    // #1173 doctrine: `creatorRequireApproval` must never feed
    // `approvalWasGenuine`. A self-released post has no reviewer decision, so
    // it must not read "Approved".
    const released = row({
      status: "SCHEDULED",
      reviewDecidedVia: null,
      campaign: OWN_CAMPAIGN,
    });
    expect(approvalWasGenuine(released)).toBe(false);
    expect(toPublicReviewView(released, NOW).status).not.toBe("APPROVED");
  });
});

describe("toPublicReviewView — approveSpendsCredits is a boolean, never a rate", () => {
  it("is false on an ordinary post", () => {
    expect(toPublicReviewView(row()).approveSpendsCredits).toBe(false);
  });

  // SPEC CHANGE (owner 2026-10-21: "disable the credits system except for
  // editing"): no approval spends credits any more, partner rail or not.
  it("is false even when the row is on the partner rail", () => {
    expect(toPublicReviewView(row({ premiumRail: true })).approveSpendsCredits).toBe(
      false,
    );
  });

  it("never serializes premiumRail itself", () => {
    const view = toPublicReviewView(row({ premiumRail: true })) as unknown as Record<
      string,
      unknown
    >;
    expect(view).not.toHaveProperty("premiumRail");
    expect(JSON.stringify(view)).not.toMatch(/premiumRail/);
  });
});
