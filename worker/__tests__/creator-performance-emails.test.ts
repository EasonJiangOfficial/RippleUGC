/**
 * Tests for the weekly creator performance check-in cron body:
 *  - a decline creator gets ONE coaching email with the weekly messageKey,
 *  - a WIN creator gets ONE celebration email with the SAME weekly key
 *    shape, and the video card targets the surging/breakout post by id,
 *  - a MIXED week (wins + declines) sends ONE email leading with the wins,
 *  - the messageKey is deterministic within an ISO week (outbox dedupe) and
 *    rolls over across weeks,
 *  - no email when NOTHING fired (quiet creators stay quiet),
 *  - the `emailOnPerformance` opt-out short-circuits BEFORE any scan work,
 *  - enqueue failures are fail-soft per creator (the rest still send),
 *  - `pickWinPostId` priority: breakout post first, else top recent post.
 *
 * Mock hygiene (per the trend-cron test learnings): vi.clearAllMocks does
 * NOT drain mockResolvedValueOnce queues, so the per-describe helpers fully
 * mockReset() every shared fn before queueing fixtures.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  postViewSnapshot: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: mockRecordAlert,
  }),
);

const mockEnqueueEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mockEnqueueEmail }));

import {
  pickWinPostId,
  runCreatorPerformanceEmails,
} from "@/worker/creator-performance-emails";
import { utcDaysAgo } from "@/lib/alerts/creator-trends/evaluate";

const NOW = new Date("2026-06-10T06:15:00.000Z"); // ISO week 2026-W24

/** postedAt helper — `daysAgo` UTC days back, mid-day. */
function at(daysAgo: number, now: Date = NOW): Date {
  return new Date(utcDaysAgo(daysAgo, now).getTime() + 10 * 60 * 60 * 1000);
}

interface CreatorFixture {
  id: string;
  email: string | null;
  name?: string | null;
  emailOnPerformance?: boolean;
  /**
   * "decline"  → MOMENTUM_DECLINE + AVG_VIEWS_DECLINE (1,000 → 100 views),
   * "surge"    → MOMENTUM_SURGE only (50 → 100 views),
   * "quiet"    → nothing fires (100 → 90 views),
   * "mixed"    → MOMENTUM_SURGE + CADENCE_COLLAPSE (3 small prior posts →
   *              1 big recent post),
   * "breakout" → BREAKOUT_POST + MOMENTUM_SURGE (5 lifetime posts, the
   *              recent post at 25x the prior one).
   */
  shape: "decline" | "surge" | "quiet" | "mixed" | "breakout";
}

/** One video row in the shared loader's select shape (one TikTok copy). */
function videoRow(creatorId: string, id: string, viewCount: number, postedAt: Date) {
  return {
    id,
    connectedAccountId: `acc-${creatorId}`,
    connectedAccount: { userId: creatorId, campaignId: null },
    platform: "TIKTOK",
    platformPostId: id,
    permalinkUrl: null,
    mediaType: "VIDEO",
    unifiedVideoLink: null,
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    viewCount,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt,
  };
}

function postsFor(c: CreatorFixture, now: Date) {
  const post = (id: string, viewCount: number, daysAgo: number) =>
    videoRow(c.id, id, viewCount, at(daysAgo, now));
  switch (c.shape) {
    case "decline":
      return [
        post(`post-prior-${c.id}`, 1_000, 8),
        post(`post-recent-${c.id}`, 100, 1),
      ];
    case "surge":
      return [
        post(`post-prior-${c.id}`, 50, 8),
        post(`post-recent-${c.id}`, 100, 1),
      ];
    case "quiet":
      return [
        post(`post-prior-${c.id}`, 100, 8),
        post(`post-recent-${c.id}`, 90, 1),
      ];
    case "mixed":
      return [
        post(`post-prior-${c.id}-1`, 20, 8),
        post(`post-prior-${c.id}-2`, 20, 9),
        post(`post-prior-${c.id}-3`, 20, 10),
        post(`post-recent-${c.id}`, 200, 1),
      ];
    case "breakout":
      return [
        post(`post-prior-${c.id}`, 200, 8),
        post(`post-recent-${c.id}`, 5_000, 1),
      ];
  }
}

/** FULL reset + fixture queueing for a set of creators (see shape map above). */
function stubCreators(creators: CreatorFixture[], now: Date = NOW) {
  mockPrisma.user.findMany.mockReset();
  mockPrisma.connectedAccount.findMany.mockReset();
  mockPrisma.platformPost.findMany.mockReset();
  mockPrisma.platformPost.findFirst.mockReset();
  mockPrisma.postViewSnapshot.findMany.mockReset();
  mockEnqueueEmail.mockReset();
  mockRecordAlert.mockReset();
  mockRecordAlert.mockResolvedValue(undefined);
  mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: false });

  mockPrisma.user.findMany.mockResolvedValue(
    creators.map((c) => ({
      id: c.id,
      email: c.email,
      name: c.name ?? "Creator " + c.id,
      emailOnPerformance: c.emailOnPerformance ?? true,
    })),
  );
  mockPrisma.connectedAccount.findMany.mockResolvedValue(
    creators.map((c) => ({ id: `acc-${c.id}`, userId: c.id })),
  );
  const posts = creators.flatMap((c) => postsFor(c, now));
  // The windowed scan selects grouping edges (mediaType); the lifetime scan
  // does not. BREAKOUT_POST needs >= 5 lifetime videos; everyone else stays
  // at 4 so the breakout rule cannot leak into the other shapes.
  mockPrisma.platformPost.findMany.mockImplementation((args) =>
    Promise.resolve(
      args.select.mediaType
        ? posts
        : creators.flatMap((c) =>
            Array.from({ length: c.shape === "breakout" ? 5 : 4 }, (_, i) => ({
              id: `lifetime-${c.id}-${i}`,
              connectedAccountId: `acc-${c.id}`,
              platform: "TIKTOK",
              platformPostId: `lifetime-${c.id}-${i}`,
              permalinkUrl: null,
              unifiedVideoLink: null,
              scheduledPostTarget: null,
              facebookCrosspostTarget: null,
              postedAt: at(1, now),
            })),
          ),
    ),
  );
  // Same-age momentum: each prior-cohort video's views at now − 7d equal its
  // fixture views (the shapes' prior figures are the same-age figures).
  mockPrisma.postViewSnapshot.findMany.mockResolvedValue(
    posts
      .filter((p) => p.id.startsWith("post-prior-"))
      .map((p) => ({ platformPostId: p.id, views: p.viewCount })),
  );
  mockPrisma.platformPost.findFirst.mockResolvedValue({
    caption: "Latest reel",
    mediaUrl: "https://media.rippleugc.com/posts/p1.jpg",
    platform: "INSTAGRAM",
    viewCount: 100,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runCreatorPerformanceEmails · decline creators", () => {
  it("sends ONE coaching email with the weekly messageKey", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", name: "Alice", shape: "decline" },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary).toMatchObject({
      creators: 1,
      emailed: 1,
      deduped: 0,
      optedOut: 0,
      errors: 0,
    });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.messageKey).toBe("creator-performance:creator-a:2026-W24");
    expect(arg.to).toBe("a@x.com");
    expect(arg.subject).toBe(
      "Your weekly performance check-in: time to bounce back",
    );
    expect(arg.html).toContain("Latest reel"); // the video card made it in
    expect(arg.html).toContain("Views dipped"); // momentum coaching chip
    expect(arg.html).toContain("This week's game plan"); // coaching tone kept
    expect(arg.html).not.toContain("Keep it going"); // no win section
    // Decline-only weeks keep the LATEST-post card lookup (orderBy, not id).
    const cardArg = mockPrisma.platformPost.findFirst.mock.calls[0][0];
    expect(cardArg.orderBy).toEqual({ postedAt: "desc" });
  });

  it("keys the SAME messageKey across re-runs within the ISO week (outbox dedupes)", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", shape: "decline" },
    ]);
    await runCreatorPerformanceEmails(NOW);

    // Saturday of the same ISO week — identical key, outbox reports dedupe.
    const saturday = new Date("2026-06-13T06:15:00.000Z");
    stubCreators(
      [{ id: "creator-a", email: "a@x.com", shape: "decline" }],
      saturday,
    );
    mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: true });
    const second = await runCreatorPerformanceEmails(saturday);

    expect(second.emailed).toBe(0);
    expect(second.deduped).toBe(1);
    expect(mockEnqueueEmail.mock.calls[0][0].messageKey).toBe(
      "creator-performance:creator-a:2026-W24",
    );
  });

  it("rolls the messageKey over to the next ISO week", async () => {
    const nextMonday = new Date("2026-06-15T06:15:00.000Z");
    stubCreators(
      [{ id: "creator-a", email: "a@x.com", shape: "decline" }],
      nextMonday,
    );
    await runCreatorPerformanceEmails(nextMonday);
    expect(mockEnqueueEmail.mock.calls[0][0].messageKey).toBe(
      "creator-performance:creator-a:2026-W25",
    );
  });
});

describe("runCreatorPerformanceEmails · win + mixed weeks", () => {
  it("celebrates a win-only week with the SAME weekly messageKey shape", async () => {
    stubCreators([
      { id: "creator-b", email: "b@x.com", name: "Bea", shape: "surge" },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary).toMatchObject({ creators: 1, emailed: 1, errors: 0 });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.messageKey).toBe("creator-performance:creator-b:2026-W24");
    expect(arg.subject).toBe("You're on a roll: big wins this week");
    expect(arg.html).toContain("Views surging"); // momentum surge chip
    expect(arg.html).toContain("Keep it going"); // win motivation section
    expect(arg.html).not.toContain("tighten up"); // no decline section
    // Win weeks load the surging post BY ID (the top recent-window post).
    const cardArg = mockPrisma.platformPost.findFirst.mock.calls[0][0];
    expect(cardArg.where).toEqual({ id: "post-recent-creator-b" });
  });

  it("targets the breakout post's card when BREAKOUT_POST fired", async () => {
    stubCreators([
      { id: "creator-b", email: "b@x.com", shape: "breakout" },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary.emailed).toBe(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.html).toContain("Breakout post"); // breakout chip rendered
    expect(arg.html).toContain("Views surging"); // surge co-fired
    const cardArg = mockPrisma.platformPost.findFirst.mock.calls[0][0];
    expect(cardArg.where).toEqual({ id: "post-recent-creator-b" });
  });

  it("a MIXED week sends ONE email leading with the wins", async () => {
    stubCreators([
      { id: "creator-m", email: "m@x.com", name: "Max", shape: "mixed" },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary).toMatchObject({ creators: 1, emailed: 1, errors: 0 });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1); // never two emails
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.messageKey).toBe("creator-performance:creator-m:2026-W24");
    expect(arg.subject).toBe(
      "Big wins this week, plus one thing to tighten up",
    );
    // Wins lead, the decline section trails.
    const winIdx = arg.html.indexOf("Views surging");
    const declineIdx = arg.html.indexOf("Posting slowed down");
    expect(winIdx).toBeGreaterThan(-1);
    expect(declineIdx).toBeGreaterThan(-1);
    expect(winIdx).toBeLessThan(declineIdx);
    expect(arg.html).toContain("One thing to tighten up");
  });
});

describe("pickWinPostId", () => {
  const post = (postId: string, viewCount: number, daysAgo: number) => ({
    postId,
    viewCount,
    likeCount: 0,
    commentCount: 0,
    postedAt: at(daysAgo),
  });

  it("prefers the breakout post even over a higher-view recent post", () => {
    const id = pickWinPostId(
      [
        {
          alertType: "BREAKOUT_POST",
          context: { postId: "p-breakout", postViews: 900 },
        },
      ],
      [post("p-top", 5_000, 1), post("p-breakout", 900, 2)],
      NOW,
    );
    expect(id).toBe("p-breakout");
  });

  it("picks the HIGHEST-views breakout when several fired", () => {
    const id = pickWinPostId(
      [
        {
          alertType: "BREAKOUT_POST",
          context: { postId: "p-small", postViews: 900 },
        },
        {
          alertType: "BREAKOUT_POST",
          context: { postId: "p-big", postViews: 4_000 },
        },
      ],
      [],
      NOW,
    );
    expect(id).toBe("p-big");
  });

  it("falls back to the top RECENT-window post (prior-window posts ignored)", () => {
    const id = pickWinPostId(
      [{ alertType: "MOMENTUM_SURGE", context: {} }],
      [
        post("p-prior-huge", 9_000, 8), // outside the recent 7d window
        post("p-recent-small", 100, 3),
        post("p-recent-top", 400, 1),
      ],
      NOW,
    );
    expect(id).toBe("p-recent-top");
  });

  it("returns null when no recent post exists", () => {
    const id = pickWinPostId(
      [{ alertType: "CONSISTENCY_MILESTONE", context: {} }],
      [post("p-prior", 100, 10)],
      NOW,
    );
    expect(id).toBeNull();
  });
});

describe("runCreatorPerformanceEmails · quiet paths", () => {
  it("sends NOTHING when nothing fired (quiet creator)", async () => {
    stubCreators([
      { id: "creator-q", email: "q@x.com", shape: "quiet" },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary.emailed).toBe(0);
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    // Nothing fired → the video-card lookup never runs either.
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("honors the emailOnPerformance opt-out BEFORE any scan work", async () => {
    stubCreators([
      {
        id: "creator-a",
        email: "a@x.com",
        emailOnPerformance: false,
        shape: "decline",
      },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary).toMatchObject({ creators: 1, emailed: 0, optedOut: 1 });
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    // The whole batch was opted out — no post scan at all.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("skips creators without an email address", async () => {
    stubCreators([{ id: "creator-a", email: null, shape: "decline" }]);
    const summary = await runCreatorPerformanceEmails(NOW);
    expect(summary).toMatchObject({ emailed: 0, optedOut: 1 });
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });
});

describe("runCreatorPerformanceEmails · fail-soft", () => {
  it("an enqueue failure never blocks the other creators", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", shape: "decline" },
      { id: "creator-c", email: "c@x.com", shape: "surge" },
    ]);
    mockEnqueueEmail
      .mockRejectedValueOnce(new Error("outbox exploded"))
      .mockResolvedValueOnce({ outboxId: "ob-2", deduped: false });

    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary.errors).toBe(1);
    expect(summary.emailed).toBe(1);
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(2);
    expect(mockEnqueueEmail.mock.calls[1][0].messageKey).toBe(
      "creator-performance:creator-c:2026-W24",
    );
  });

  it("a batch-level scan failure files a SystemAlert and the run completes", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", shape: "decline" },
    ]);
    mockPrisma.platformPost.findMany.mockReset();
    mockPrisma.platformPost.findMany.mockRejectedValue(
      new Error("scan exploded"),
    );

    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary.errors).toBe(1);
    expect(summary.emailed).toBe(0);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
      severity: "ERROR",
      source: "cron/creator-performance-emails",
      code: "WORKER_UNHANDLED_ERROR",
    });
  });
});

describe("runCreatorPerformanceEmails · scan shape", () => {
  it("scans the community-style lens: no campaign scope, marked-irrelevant kept, money-free select", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", shape: "decline" },
    ]);
    await runCreatorPerformanceEmails(NOW);

    const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.connectedAccount).not.toHaveProperty("campaign");
    expect(arg.where).not.toHaveProperty("markedIrrelevantAt");
    expect(arg.where.postedAt).toEqual({ gte: utcDaysAgo(34, NOW) });
    expect(arg.where.mediaType).toEqual({ in: ["VIDEO", "REELS", "REEL"] });
    // Metrics + video identity only: never a pay-snapshot column.
    expect(Object.keys(arg.select).sort()).toEqual(
      [
        "id", "connectedAccountId", "connectedAccount", "platformPostId", "platform",
        "permalinkUrl", "mediaType", "unifiedVideoLink", "scheduledPostTarget",
        "facebookCrosspostTarget", "viewCount", "likeCount", "commentCount",
        "shareCount", "savedCount", "postedAt",
      ].sort(),
    );
  });

  it("judges one video once: a cross-posted decline counts its best copy, not the sum", async () => {
    stubCreators([{ id: "creator-a", email: "a@x.com", shape: "decline" }]);
    // The recent video also lives on Instagram (same unified video). Best copy
    // 500 vs 1,000 = 0.5: a decline. Summed per row it would read 500 + 400 =
    // 900 (0.9) and nothing would fire.
    const link = { unifiedVideoId: "uv-recent" };
    const posts = [
      videoRow("creator-a", "post-prior-creator-a", 1_000, at(8)),
      { ...videoRow("creator-a", "post-recent-creator-a", 500, at(1)), unifiedVideoLink: link },
      { ...videoRow("creator-a", "post-recent-ig", 400, at(1)), platform: "INSTAGRAM", unifiedVideoLink: link },
    ];
    mockPrisma.platformPost.findMany.mockImplementation((args) =>
      Promise.resolve(args.select.mediaType ? posts : []),
    );

    await runCreatorPerformanceEmails(NOW);

    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.html).toContain("Views dipped");
    expect(arg.html).toContain("-50%"); // 500 vs 1,000, never the 900 sum
    // One batched snapshot read for the batch's prior-cohort copies.
    expect(mockPrisma.postViewSnapshot.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.postViewSnapshot.findMany.mock.calls[0][0].where.platformPostId)
      .toEqual({ in: ["post-prior-creator-a"] });
  });

  it("hides the views comparison when the same-age figure is unknown", async () => {
    // mixed: CADENCE_COLLAPSE still fires; momentum is unknown without snapshots.
    stubCreators([{ id: "creator-m", email: "m@x.com", shape: "mixed" }]);
    mockPrisma.postViewSnapshot.findMany.mockResolvedValue([]);

    await runCreatorPerformanceEmails(NOW);

    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.html).toContain("Posting slowed down");
    expect(arg.html).not.toContain("views vs the week before");
    expect(arg.html).not.toMatch(/>Views<\/p>/);
    expect(arg.html).not.toContain("holding steady");
  });

  it("skips momentum when the prior cohort has no same-age snapshot", async () => {
    stubCreators([{ id: "creator-b", email: "b@x.com", shape: "surge" }]);
    mockPrisma.postViewSnapshot.findMany.mockResolvedValue([]);

    const summary = await runCreatorPerformanceEmails(NOW);

    // The surge was the only rule; without same-age views nothing fires.
    expect(summary.emailed).toBe(0);
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });
});
