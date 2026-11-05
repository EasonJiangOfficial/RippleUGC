/**
 * Template tests for the creator performance check-in + post milestone
 * congrats emails, plus the shared video card:
 *  - the check-in's three tones: decline-only coaching, win-only
 *    celebration, and mixed weeks leading with the wins,
 *  - per-tier subject/message uniqueness (each tier's copy is distinct),
 *  - the owner copy mandate: NO em dashes or en dashes anywhere in ANY
 *    template output (explicit regression test over declines, wins, and
 *    the mixed variant),
 *  - video-card graceful degradation: expiring/missing thumbnails drop the
 *    post-thumbnail <img> (never a broken image) while caption/stats stay,
 *  - HTML escaping of user-controlled captions and names,
 *  - deterministic ISO week labels for the weekly dedupe messageKey.
 */
import { describe, it, expect } from "vitest";
import {
  buildCreatorPerformanceEmail,
  isoWeekLabel,
  PERFORMANCE_DECLINE_TYPES,
  PERFORMANCE_WIN_TYPES,
  type CreatorPerformanceEmailInput,
} from "@/lib/email/creator-performance";
import {
  buildPostMilestoneEmail,
  MILESTONE_COPY,
} from "@/lib/email/post-milestone";
import {
  emailVideoCard,
  isEmailSafeThumbnailUrl,
  platformLabel,
} from "@/lib/email/video-card";
import { MILESTONE_TIERS } from "@/lib/milestones/select";

const EM_OR_EN_DASH = /[—–]/; // — or –

function performanceInput(
  over: Partial<CreatorPerformanceEmailInput> = {},
): CreatorPerformanceEmailInput {
  return {
    creatorName: "Alice Example",
    wins: [],
    declines: [{ alertType: "MOMENTUM_DECLINE" }],
    stats: {
      recentViews: 380,
      priorViews: 1_000,
      recentVideos: 2,
      priorVideos: 5,
    },
    videoCard: {
      caption: "My latest cooking reel",
      thumbnailUrl: "https://media.rippleugc.com/posts/p1.jpg",
      platform: "INSTAGRAM",
      viewCount: 320,
    },
    ...over,
  };
}

/** Win-only variant: surging week (views up), no declines. */
function winInput(
  over: Partial<CreatorPerformanceEmailInput> = {},
): CreatorPerformanceEmailInput {
  return performanceInput({
    wins: [{ alertType: "MOMENTUM_SURGE" }],
    declines: [],
    stats: {
      recentViews: 1_000,
      priorViews: 380,
      recentVideos: 5,
      priorVideos: 2,
    },
    ...over,
  });
}

describe("isoWeekLabel", () => {
  it("is deterministic and zero-padded within a week", () => {
    expect(isoWeekLabel(new Date("2026-06-10T06:15:00.000Z"))).toBe("2026-W24");
    // Same ISO week, different day/time → same label (the dedupe invariant).
    expect(isoWeekLabel(new Date("2026-06-08T00:00:00.000Z"))).toBe("2026-W24");
    expect(isoWeekLabel(new Date("2026-06-14T23:59:59.000Z"))).toBe("2026-W24");
    expect(isoWeekLabel(new Date("2026-06-15T00:00:00.000Z"))).toBe("2026-W25");
  });

  it("handles ISO year boundaries (Jan 1 can belong to the prior ISO year)", () => {
    expect(isoWeekLabel(new Date("2026-01-01T12:00:00.000Z"))).toBe("2026-W01");
    // 2027-01-01 is a Friday — still ISO week 53 of 2026.
    expect(isoWeekLabel(new Date("2027-01-01T12:00:00.000Z"))).toBe("2026-W53");
  });
});

describe("buildCreatorPerformanceEmail", () => {
  it("decline-only with flat or rising views does not claim a dip", () => {
    // ENGAGEMENT_DECLINE / CADENCE_COLLAPSE / GOING_DORMANT can fire while
    // views are flat or up; the framing must stay truthful.
    // A non-view decline type: MOMENTUM_DECLINE by definition implies a
    // views drop, so a flat-or-up week can only fire the other types.
    const { subject, html } = buildCreatorPerformanceEmail(
      performanceInput({
        declines: [{ alertType: "ENGAGEMENT_DECLINE" }],
        stats: {
          recentViews: 1200,
          priorViews: 1000,
          recentVideos: 2,
          priorVideos: 5,
        },
      }),
    );
    expect(subject).toBe(
      "Your weekly performance check-in: one thing to tighten up",
    );
    expect(html).toContain("holding steady");
    expect(html).not.toContain("dipped");
    expect(html).toContain("+20%"); // the delta block stays honest too
  });

  it("renders the encouraging subject, deltas, bars, and the video card", () => {
    const { subject, html } = buildCreatorPerformanceEmail(performanceInput());
    expect(subject).toBe(
      "Your weekly performance check-in: time to bounce back",
    );
    expect(html).toContain("-62%"); // 1,000 → 380 views, rounded
    expect(html).toContain("Views");
    expect(html).toContain("Posts published");
    expect(html).toContain("1,000");
    expect(html).toContain("My latest cooking reel");
    expect(html).toContain("/dashboard");
  });

  it("renders one coaching section per distinct decline type", () => {
    const { html } = buildCreatorPerformanceEmail(
      performanceInput({
        declines: [
          { alertType: "MOMENTUM_DECLINE" },
          { alertType: "GOING_DORMANT" },
          { alertType: "MOMENTUM_DECLINE" }, // duplicate — rendered once
        ],
      }),
    );
    expect(html.match(/Views dipped/g)).toHaveLength(1);
    expect(html.match(/Time to post again/g)).toHaveLength(1);
  });

  it("degrades gracefully without a video card", () => {
    const { html } = buildCreatorPerformanceEmail(
      performanceInput({ videoCard: null }),
    );
    expect(html).not.toContain('alt="Post thumbnail"');
    expect(html).not.toContain("Your latest post");
    expect(html).toContain("This week's game plan");
  });

  it("escapes user-controlled creator names", () => {
    const { html } = buildCreatorPerformanceEmail(
      performanceInput({ creatorName: '<img onerror="x"> Mallory' }),
    );
    expect(html).not.toContain('<img onerror="x">');
    expect(html).toContain("&lt;img");
  });

  it("contains NO em or en dashes for ANY decline type (owner mandate)", () => {
    for (const alertType of PERFORMANCE_DECLINE_TYPES) {
      const { subject, html } = buildCreatorPerformanceEmail(
        performanceInput({ declines: [{ alertType }] }),
      );
      expect(subject).not.toMatch(EM_OR_EN_DASH);
      expect(html).not.toMatch(EM_OR_EN_DASH);
    }
  });
});

describe("buildCreatorPerformanceEmail · unknown same-age views", () => {
  it("shows no views delta or bars, and claims neither a dip nor steady views", () => {
    const { subject, html } = buildCreatorPerformanceEmail({
      creatorName: "Sam",
      wins: [],
      declines: [{ alertType: "CADENCE_COLLAPSE" }],
      stats: { recentViews: 4_700, priorViews: null, recentVideos: 1, priorVideos: 4 },
      videoCard: null,
    });
    expect(html).not.toContain("views vs the week before");
    expect(html).not.toMatch(/>Views<\/p>/);
    expect(html).toContain("Posts published"); // the post-count bars stay
    expect(html).not.toContain("dipped");
    expect(html).not.toContain("holding steady");
    expect(subject).toBe("Your weekly performance check-in: one thing to tighten up");
  });
});

describe("buildCreatorPerformanceEmail · win weeks", () => {
  it("renders the celebratory subject, green delta, and keep-it-going copy", () => {
    const { subject, html } = buildCreatorPerformanceEmail(winInput());
    expect(subject).toBe("You're on a roll: big wins this week");
    expect(html).toContain("+163%"); // 380 → 1,000 views, rounded, green/up
    expect(html).toContain("#059669"); // EMAIL_BRAND.success on the delta
    expect(html).toContain("Views surging"); // momentum surge chip
    expect(html).toContain("Keep it going");
    expect(html).toContain("Double down");
    // Pure celebration: no coaching tone anywhere.
    expect(html).not.toContain("This week's game plan");
    expect(html).not.toContain("tighten up");
  });

  it("labels the video card as the standout post on win weeks", () => {
    const { html } = buildCreatorPerformanceEmail(winInput());
    expect(html).toContain("Your standout post");
    expect(html).not.toContain("Your latest post");
    // Decline-only weeks keep the latest-post label.
    const decline = buildCreatorPerformanceEmail(performanceInput());
    expect(decline.html).toContain("Your latest post");
    expect(decline.html).not.toContain("Your standout post");
  });

  it("renders one motivation section per DISTINCT win type", () => {
    const { html } = buildCreatorPerformanceEmail(
      winInput({
        wins: [
          { alertType: "BREAKOUT_POST" },
          { alertType: "CONSISTENCY_MILESTONE" },
          { alertType: "BREAKOUT_POST" }, // duplicate — rendered once
        ],
      }),
    );
    expect(html.match(/Breakout post/g)).toHaveLength(1);
    expect(html.match(/Posting streak/g)).toHaveLength(1);
  });

  it("MIXED weeks lead with the wins, then ONE tighten-up section", () => {
    const { subject, html } = buildCreatorPerformanceEmail(
      winInput({
        wins: [{ alertType: "ENGAGEMENT_SURGE" }],
        declines: [{ alertType: "CADENCE_COLLAPSE" }],
      }),
    );
    expect(subject).toBe("Big wins this week, plus one thing to tighten up");
    const winIdx = html.indexOf("Engagement climbing");
    const declineIdx = html.indexOf("Posting slowed down");
    expect(winIdx).toBeGreaterThan(-1);
    expect(declineIdx).toBeGreaterThan(-1);
    expect(winIdx).toBeLessThan(declineIdx);
    expect(html).toContain("One thing to tighten up");
    expect(html).not.toContain("This week's game plan");
  });

  it("every win type renders its own DISTINCT chip and copy", () => {
    const rendered = PERFORMANCE_WIN_TYPES.map(
      (alertType) =>
        buildCreatorPerformanceEmail(
          winInput({ wins: [{ alertType }], videoCard: null }),
        ).html,
    );
    expect(new Set(rendered).size).toBe(PERFORMANCE_WIN_TYPES.length);
    expect(rendered[0]).toContain("Views surging");
    expect(rendered[1]).toContain("Engagement climbing");
    expect(rendered[2]).toContain("Breakout post");
    expect(rendered[3]).toContain("Posting streak");
  });

  it("contains NO em or en dashes for ANY win type or the mixed variant (owner mandate)", () => {
    for (const alertType of PERFORMANCE_WIN_TYPES) {
      const { subject, html } = buildCreatorPerformanceEmail(
        winInput({ wins: [{ alertType }] }),
      );
      expect(subject).not.toMatch(EM_OR_EN_DASH);
      expect(html).not.toMatch(EM_OR_EN_DASH);
    }
    // The everything-fired mixed email: all wins + all declines at once.
    const mixed = buildCreatorPerformanceEmail(
      winInput({
        wins: PERFORMANCE_WIN_TYPES.map((alertType) => ({ alertType })),
        declines: PERFORMANCE_DECLINE_TYPES.map((alertType) => ({
          alertType,
        })),
      }),
    );
    expect(mixed.subject).not.toMatch(EM_OR_EN_DASH);
    expect(mixed.html).not.toMatch(EM_OR_EN_DASH);
  });
});

describe("buildPostMilestoneEmail", () => {
  it("every tier has DISTINCT subject, headline, and message copy", () => {
    const subjects = new Set<string>();
    const headlines = new Set<string>();
    const messages = new Set<string>();
    for (const tier of MILESTONE_TIERS) {
      subjects.add(MILESTONE_COPY[tier].subject);
      headlines.add(MILESTONE_COPY[tier].headline);
      messages.add(MILESTONE_COPY[tier].message);
    }
    expect(subjects.size).toBe(MILESTONE_TIERS.length);
    expect(headlines.size).toBe(MILESTONE_TIERS.length);
    expect(messages.size).toBe(MILESTONE_TIERS.length);
  });

  it("subjects carry the formatted milestone number", () => {
    expect(MILESTONE_COPY[5_000].subject).toContain("5,000");
    expect(MILESTONE_COPY[1_000_000].subject).toContain("1,000,000");
    expect(MILESTONE_COPY[1_000_000].subject).toContain(
      "Millionaire Views Club",
    );
  });

  it("renders the huge milestone number, the card, and the post CTA", () => {
    const { subject, html } = buildPostMilestoneEmail({
      tier: 50_000,
      creatorName: "Alice",
      videoCard: {
        caption: "Breakout video",
        thumbnailUrl: null,
        platform: "TIKTOK",
        viewCount: 61_234,
      },
      postUrl: "https://www.tiktok.com/@alice/video/123",
    });
    expect(subject).toBe("50,000 views. This is a breakout");
    expect(html).toContain("50,000");
    expect(html).toContain("Breakout video");
    expect(html).toContain("TikTok");
    expect(html).toContain("https://www.tiktok.com/@alice/video/123");
    expect(html).toContain("See your post live");
  });

  it("falls back to the dashboard CTA when no live post URL exists", () => {
    const { html } = buildPostMilestoneEmail({
      tier: 5_000,
      creatorName: null,
      videoCard: {
        caption: null,
        thumbnailUrl: null,
        platform: "INSTAGRAM",
        viewCount: 5_100,
      },
      postUrl: null,
    });
    expect(html).toContain("/dashboard");
    expect(html).toContain("Open my dashboard");
  });

  it("contains NO em or en dashes for ANY tier (owner mandate)", () => {
    for (const tier of MILESTONE_TIERS) {
      const { subject, html } = buildPostMilestoneEmail({
        tier,
        creatorName: "Alice",
        videoCard: {
          caption: "A caption",
          thumbnailUrl: "https://media.rippleugc.com/posts/p1.jpg",
          platform: "YOUTUBE",
          viewCount: tier,
        },
        postUrl: "https://youtu.be/abc123",
      });
      expect(subject).not.toMatch(EM_OR_EN_DASH);
      expect(html).not.toMatch(EM_OR_EN_DASH);
    }
  });
});

describe("emailVideoCard", () => {
  it("drops the thumbnail entirely when none exists (no broken image)", () => {
    const html = emailVideoCard({
      caption: "No thumb post",
      thumbnailUrl: null,
      platform: "TIKTOK",
      viewCount: 1_234,
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("No thumb post");
    expect(html).toContain("1,234");
    expect(html).toContain("TikTok");
  });

  it("drops EXPIRING signed CDN thumbnails (Instagram/TikTok) too", () => {
    const html = emailVideoCard({
      caption: "Signed URL post",
      thumbnailUrl:
        "https://scontent.cdninstagram.com/v/t51.1234.jpg?_nc_sig=abc&oe=66",
      platform: "INSTAGRAM",
      viewCount: 10,
    });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("cdninstagram");
    expect(html).toContain("Signed URL post");
  });

  it("keeps durable mirror and YouTube CDN thumbnails", () => {
    const durable = emailVideoCard({
      caption: "Mirrored",
      thumbnailUrl: "https://media.rippleugc.com/posts/p1.jpg",
      platform: "INSTAGRAM",
      viewCount: 10,
    });
    expect(durable).toContain(
      '<img src="https://media.rippleugc.com/posts/p1.jpg"',
    );
    const youtube = emailVideoCard({
      caption: "YT",
      thumbnailUrl: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
      platform: "YOUTUBE",
      viewCount: 10,
    });
    expect(youtube).toContain("<img");
  });

  it("HTML-escapes user-controlled captions", () => {
    const html = emailVideoCard({
      caption: '<script>alert("xss")</script> & "quotes"',
      thumbnailUrl: null,
      platform: "INSTAGRAM",
      viewCount: 5,
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
    expect(html).toContain("&quot;quotes&quot;");
  });

  it("truncates long captions and falls back for empty ones", () => {
    const html = emailVideoCard({
      caption: "x".repeat(300),
      thumbnailUrl: null,
      platform: "TIKTOK",
      viewCount: 5,
    });
    expect(html).toContain("…");
    expect(html).not.toContain("x".repeat(120));
    const empty = emailVideoCard({
      caption: "   ",
      thumbnailUrl: null,
      platform: "TIKTOK",
      viewCount: 5,
    });
    expect(empty).toContain("Untitled post");
  });
});

describe("isEmailSafeThumbnailUrl", () => {
  it("accepts only durable https hosts", () => {
    expect(
      isEmailSafeThumbnailUrl("https://media.rippleugc.com/a.jpg"),
    ).toBe(true);
    expect(
      isEmailSafeThumbnailUrl("https://bucket.s3.us-east-1.amazonaws.com/a"),
    ).toBe(true);
    expect(isEmailSafeThumbnailUrl("https://i.ytimg.com/vi/x/hq.jpg")).toBe(
      true,
    );
    expect(isEmailSafeThumbnailUrl("https://img.youtube.com/vi/x/0.jpg")).toBe(
      true,
    );
  });

  it("rejects expiring, relative, non-https, and garbage URLs", () => {
    expect(
      isEmailSafeThumbnailUrl("https://scontent.cdninstagram.com/a.jpg"),
    ).toBe(false);
    expect(
      isEmailSafeThumbnailUrl(
        "https://p16-sign.tiktokcdn-us.com/obj/x?x-expires=1",
      ),
    ).toBe(false);
    expect(isEmailSafeThumbnailUrl("/api/thumbnail?id=x")).toBe(false);
    expect(isEmailSafeThumbnailUrl("http://media.rippleugc.com/a.jpg")).toBe(
      false,
    );
    expect(isEmailSafeThumbnailUrl(null)).toBe(false);
    expect(isEmailSafeThumbnailUrl("")).toBe(false);
    expect(isEmailSafeThumbnailUrl("not a url")).toBe(false);
    // Host SUFFIX spoof: evil-amazonaws.com must not pass the .amazonaws.com
    // dot-suffix check.
    expect(
      isEmailSafeThumbnailUrl("https://evil-amazonaws.com/a.jpg"),
    ).toBe(false);
  });
});

describe("platformLabel", () => {
  it("labels all four platforms and passes unknowns through", () => {
    expect(platformLabel("INSTAGRAM")).toBe("Instagram");
    expect(platformLabel("TIKTOK")).toBe("TikTok");
    expect(platformLabel("YOUTUBE")).toBe("YouTube");
    expect(platformLabel("FACEBOOK")).toBe("Facebook");
    expect(platformLabel("THREADS")).toBe("THREADS");
  });
});
