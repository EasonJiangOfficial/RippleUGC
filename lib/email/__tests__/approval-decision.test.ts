/**
 * Approval-decision email template tests (pure render — no DB).
 *
 * Covers: subject lines for both decisions, the quoted reason block vs the
 * explicit "No reason provided" fallback, HTML-escaping of every user-
 * controlled string, the post deep-link URL, the automatic ("after the review
 * window") wording, platform prettification, and caption first-line capping.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { buildApprovalDecisionEmail } from "../approval-decision";

function base(overrides: Partial<Parameters<typeof buildApprovalDecisionEmail>[0]> = {}) {
  return {
    postId: "post-1",
    decision: "REJECTED" as const,
    campaignName: "Summer Launch",
    caption: "Check out my new video\nwith a second line",
    platforms: ["TIKTOK", "INSTAGRAM", "YOUTUBE"],
    reason: null,
    decidedByName: "Acme Brand",
    automatic: false,
    hasBrand: true,
    ...overrides,
  };
}

beforeEach(() => {
  process.env.NEXTAUTH_URL = "https://app.rippleugc.test";
});

describe("subjects", () => {
  it("APPROVED → 'Your post was approved ✅'", () => {
    const { subject } = buildApprovalDecisionEmail(
      base({ decision: "APPROVED" }),
    );
    expect(subject).toBe("Your post was approved ✅");
  });

  it("REJECTED → 'Your post needs changes'", () => {
    const { subject } = buildApprovalDecisionEmail(base());
    expect(subject).toBe("Your post needs changes");
  });
});

describe("deep link", () => {
  it("links to ${NEXTAUTH_URL}/posts/{id} on both decisions", () => {
    expect(buildApprovalDecisionEmail(base()).html).toContain(
      "https://app.rippleugc.test/posts/post-1",
    );
    expect(
      buildApprovalDecisionEmail(base({ decision: "APPROVED" })).html,
    ).toContain("https://app.rippleugc.test/posts/post-1");
  });
});

describe("reason block", () => {
  it("includes the reason inside the 'Brand feedback' block", () => {
    const { html } = buildApprovalDecisionEmail(
      base({ reason: "Please add the campaign hashtag" }),
    );
    expect(html).toContain("Brand feedback");
    expect(html).toContain("Please add the campaign hashtag");
    expect(html).not.toContain("No reason provided");
  });

  it("falls back to 'No reason provided' when the reason is null", () => {
    const { html } = buildApprovalDecisionEmail(base({ reason: null }));
    expect(html).toContain("Brand feedback");
    expect(html).toContain("No reason provided");
  });

  it("HTML-escapes the reason (no raw markup reaches the inbox)", () => {
    const { html } = buildApprovalDecisionEmail(
      base({ reason: '<img src=x onerror=alert(1)> & "quotes"' }),
    );
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&amp; &quot;quotes&quot;");
  });

  it("APPROVED never renders a reason block", () => {
    const { html } = buildApprovalDecisionEmail(
      base({ decision: "APPROVED", reason: "ignored" }),
    );
    expect(html).not.toContain("Brand feedback");
    expect(html).not.toContain("No reason provided");
  });

  it("heading is 'Brand feedback' for a brand-sponsored reject", () => {
    const { html } = buildApprovalDecisionEmail(base({ hasBrand: true, reason: "fix it" }));
    expect(html).toContain("Brand feedback");
    expect(html).not.toContain("Ripple team feedback");
  });

  it("heading is 'Ripple team feedback' for a brandless (Ultra-managed) reject — never 'Brand feedback'", () => {
    const { html } = buildApprovalDecisionEmail(base({ hasBrand: false, reason: "fix it" }));
    expect(html).toContain("Ripple team feedback");
    expect(html).not.toContain("Brand feedback");
  });
});

describe("body copy", () => {
  it("manual APPROVED names the decider and says it will publish as scheduled", () => {
    const { html } = buildApprovalDecisionEmail(base({ decision: "APPROVED" }));
    expect(html).toContain("approved by Acme Brand");
    expect(html).toContain("publish as scheduled");
  });

  it("manual REJECTED names the decider and the campaign", () => {
    const { html } = buildApprovalDecisionEmail(base());
    expect(html).toContain("rejected by Acme Brand");
    expect(html).toContain("Summer Launch");
  });

  it("automatic decisions use the 'after the review window' wording, no decider name", () => {
    const approved = buildApprovalDecisionEmail(
      base({ decision: "APPROVED", automatic: true, decidedByName: null }),
    ).html;
    expect(approved).toContain("automatically approved after the review window");

    const rejected = buildApprovalDecisionEmail(
      base({ automatic: true, decidedByName: null }),
    ).html;
    expect(rejected).toContain("automatically rejected after the review window");
  });

  it("escapes campaign name + decider name", () => {
    const { html } = buildApprovalDecisionEmail(
      base({ campaignName: "<b>Evil</b>", decidedByName: "<i>Bad</i>" }),
    );
    expect(html).not.toContain("<b>Evil</b>");
    expect(html).not.toContain("<i>Bad</i>");
    expect(html).toContain("&lt;b&gt;Evil&lt;/b&gt;");
  });
});

describe("reviewer footnote (brand vs Ultra-managed)", () => {
  // Test 16: a brand-sponsored post says "a brand reviewed"; an ULTRA creator's
  // own / community post (hasBrand:false) says "your Ripple team reviewed" —
  // never "a brand". Asserted on BOTH decisions and BOTH directions.
  it("brand-sponsored → 'a brand reviewed' on approve + reject", () => {
    const approved = buildApprovalDecisionEmail(
      base({ decision: "APPROVED", hasBrand: true }),
    ).html;
    expect(approved).toContain("a brand reviewed a post");
    expect(approved).not.toContain("your Ripple team reviewed");

    const rejected = buildApprovalDecisionEmail(base({ hasBrand: true })).html;
    expect(rejected).toContain("a brand reviewed a post");
    expect(rejected).not.toContain("your Ripple team reviewed");
  });

  it("brandless (Ultra-managed) → 'your Ripple team reviewed', never 'a brand'", () => {
    const approved = buildApprovalDecisionEmail(
      base({ decision: "APPROVED", hasBrand: false }),
    ).html;
    expect(approved).toContain("your Ripple team reviewed a post");
    expect(approved).not.toContain("a brand reviewed a post");

    const rejected = buildApprovalDecisionEmail(base({ hasBrand: false })).html;
    expect(rejected).toContain("your Ripple team reviewed a post");
    expect(rejected).not.toContain("a brand reviewed a post");
  });
});

describe("details block", () => {
  it("shows campaign, the caption FIRST LINE only, and prettified platforms", () => {
    const { html } = buildApprovalDecisionEmail(base());
    expect(html).toContain("Check out my new video");
    expect(html).not.toContain("with a second line");
    expect(html).toContain("TikTok, Instagram, YouTube");
  });

  it("caps a very long caption first line", () => {
    const { html } = buildApprovalDecisionEmail(
      base({ caption: "z".repeat(500) }),
    );
    expect(html).not.toContain("z".repeat(200));
    expect(html).toContain("…");
  });

  it("omits empty rows (no campaign / caption / platforms)", () => {
    const { html } = buildApprovalDecisionEmail(
      base({ campaignName: null, caption: null, platforms: [] }),
    );
    expect(html).not.toContain("Campaign");
    expect(html).not.toContain(">Platforms<");
  });
});
